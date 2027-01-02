import { revision, sourceId, type Diagnostic, type Origin, type Request, type Result } from "../contracts/index.ts";
import { board, type Board } from "./board.ts";
import { context, encode, hash, orientation, point, requireUuid, type Identity, type SourceForm } from "./model.ts";
import { checkVersions, children, field, need, one, optional, parse, property, value, type Form } from "./sexpr.ts";

export type Files = ReadonlyMap<string, Uint8Array>;
export type Project = Readonly<{
  documents: ReadonlyMap<string, SourceForm>;
  settings: unknown;
  original: (key: string) => Uint8Array;
  board: Board | undefined;
  sheets: readonly Sheet[];
  libraries: readonly Library[];
  access: "inspection";
}>;
type Library = { name: string; kind: "symbol" | "footprint"; uri: string; members: Map<string, Form> };

const formats = new Map([
  ["kicad_sch", "kicad_sch"], ["kicad_pcb", "kicad_pcb"], ["kicad_mod", "footprint"],
  ["kicad_sym", "kicad_symbol_lib"], ["sym-lib-table", "sym_lib_table"], ["fp-lib-table", "fp_lib_table"],
]);

export function checkName(name: string) {
  if (!name || /[\\:\x00-\x1f]/.test(name) || name.split("/").some(p => !p || p === ".." || p === ".")) {
    throw Error("Expected a project-relative resource name");
  }
  return name;
}

type ImportOptions = { libraryAliases?: readonly { uri: string; target: string }[] };

// Only match exact table strings outside the project's virtual root.
// A binding cannot replace a normally resolvable project resource.
function libraryBindings(entries: NonNullable<ImportOptions["libraryAliases"]>) {
  if (!Array.isArray(entries) || entries.length > 4096) throw Error("Invalid library aliases");
  const aliases = new Map<string,string>();
  for (const {uri,target} of entries) {
    if (typeof uri !== "string" || typeof target !== "string" ||
        uri.length > 4096 || target.length > 4096 || !uri.startsWith("${KIPRJMOD}/../") ||
        target.includes("$") || aliases.has(uri)) throw Error("Invalid or duplicate library alias");
    checkName(uri.slice("${KIPRJMOD}/".length).replace(/^(\.\.\/)+/, ""));
    aliases.set(uri,checkName(target));
  }
  return aliases;
}

function libraries(docs: Map<string, SourceForm>, diagnostics: Diagnostic[], aliases: ReadonlyMap<string,string>) {
  const result: Library[] = [];
  const used = new Set<string>();
  for (const kind of ["symbol", "footprint"] as const) {
    const table = docs.get(kind === "symbol" ? "sym-lib-table" : "fp-lib-table");
    if (!table) continue;
    const names = new Set<string>();
    for (const lib of children(table.root, "lib")) {
      const name = field(lib, "name"), uri = field(lib, "uri");
      if (names.has(name)) throw Error("Ambiguous library nickname");
      names.add(name);
      const members = new Map<string, Form>();
      const target = aliases.get(uri);
      const relative = target ?? uri.replace(/^\$\{KIPRJMOD\}\//, "");
      if (field(lib, "type") === "KiCad" && !one(lib, "disabled")) {
        if (kind === "symbol") {
          const file = docs.get(relative);
          if (file?.root.tag === "kicad_symbol_lib") {
            for (const symbol of children(file.root, "symbol")) {
              if (members.has(value(symbol))) throw Error("Duplicate library symbol");
              members.set(value(symbol), symbol);
            }
          }
        } else {
          for (const [key, doc] of docs) {
            if (doc.root.tag !== "footprint" || !key.includes("/") || key.slice(0, key.lastIndexOf("/")) !== relative) continue;
            // The native loader assigns the library ID from the file stem.
            // Preserve the expression exactly, even if the file was renamed.
            value(doc.root); // The stored name must still be an atom.
            const id = key.slice(relative.length + 1, -".kicad_mod".length);
            if (!id) throw Error("Empty footprint member name");
            if (members.has(id)) throw Error("Duplicate footprint");
            members.set(id, doc.root);
          }
        }
      }
      if (target) {
        if (used.has(uri) || !members.size || !target.endsWith(kind === "symbol" ? ".kicad_sym" : ".pretty"))
          throw Error("Ambiguous or unresolved library alias");
        used.add(uri);
      }
      if (!members.size) diagnostics.push({ code: "kicad.library", severity: "warning",
        message: "Library unresolved. Supply its approved local resources.", origin: table.origin });
      result.push({ name, kind, uri, members });
    }
  }
  if (used.size !== aliases.size) throw Error("Unused library alias");
  return result;
}

function readSheet(doc: SourceForm, path: string, scope: string, name: string,
  libs: Library[], diagnostics: Diagnostic[]) {
  const { root } = doc;
  const { identity, warn } = context(doc, scope, diagnostics);
  const embedded = one(root, "lib_symbols");
  const cache = new Map<string, Form>();
  for (const def of embedded ? children(embedded, "symbol") : []) {
    if (cache.has(value(def))) throw Error("Duplicate cached symbol");
    cache.set(value(def), def);
  }
  const symbols = children(root, "symbol").map(node => {
    const instances = one(node, "instances");
    const candidates = instances ? children(instances, "project").filter(p => value(p) === name)
      .flatMap(p => children(p, "path")).filter(p => value(p).toLowerCase() === path) : [];
    if (candidates.length > 1) throw Error("Ambiguous symbol instance");
    const instance = candidates[0];
    if (!instance) warn(node, "instance", "Missing project instance. Treat displayed reference as unverified.");
    const lib = field(node, "lib_id"), [nick, member] = lib.split(":");
    const external = libs.find(l => l.kind === "symbol" && l.name === nick)?.members.get(member ?? "");
    const definition = cache.get(optional(node, "lib_name") ?? lib) ?? external;
    if (!definition) warn(node, "symbol", "No authorized symbol definition. Pin shape unavailable.");
    const at = need(node, "at");
    return { ...identity(node), reference: instance ? field(instance, "reference") : property(node, "Reference")?.value,
      verifiedInstance: !!instance, unit: optional(instance ?? node, "unit") ?? optional(node, "unit"),
      inBom: optional(node, "in_bom"), onBoard: optional(node, "on_board"),
      lib, definition, value: property(node, "Value")?.value, footprint: property(node, "Footprint")?.value,
      at: point("sheet", at), angle: orientation(at), mirror: optional(node, "mirror"),
      pins: children(node, "pin").map(p => ({ ...identity(p), number: value(p) })) };
  });
  const wires = children(root, "wire").map(node => ({
    ...identity(node), points: children(need(node, "pts"), "xy").map(p => point("sheet", p)),
  }));
  const labels = children(root).filter(n => ["label", "global_label", "hierarchical_label"].includes(n.tag))
    .map(n => ({ ...identity(n), kind: n.tag, text: value(n), at: point("sheet", need(n, "at")) }));
  const junctions = children(root, "junction").map(n => ({ ...identity(n), at: point("sheet", need(n, "at")) }));
  const sheets = children(root, "sheet").map(n => {
    const file = property(n, "Sheetfile") ?? property(n, "Sheet file");
    if (!file) throw Error("Missing child sheet file");
    return { ...identity(n), file: file.value, path: path + "/" + requireUuid(n),
      pins: children(n, "pin").map(p => ({ ...identity(p), name: value(p), at: point("sheet", need(p, "at")) })) };
  });
  return { path, uuid: requireUuid(root), origin: doc.origin, symbols, wires, labels, junctions, sheets };
}
export type Sheet = ReturnType<typeof readSheet>;

// Name is the root stem without an extension. The host supplies the complete
// authorized resource set. No filesystem lookup, environment expansion or fetch.
export async function importProject(ticket: Request, name: string, files: Files,
  options: ImportOptions = {}): Promise<Result<Project>> {
  const diagnostics: Diagnostic[] = [];
  const origins: Origin[] = [];
  const documents = new Map<string, SourceForm>();
  let settings: unknown;
  let origin: Origin | undefined;
  try {
    if (checkName(name).includes("/")) throw Error("Expected a root project name");
    const aliases = libraryBindings(options.libraryAliases ?? []);
    let budget = 128 * 1024 * 1024;
    for (const bytes of files.values()) {
      budget -= bytes.byteLength;
      if (bytes.byteLength > 64 * 1024 * 1024 || budget < 0 || files.size > 4096) throw Error("Project too large");
    }
    const copies = Array.from(files, ([key, bytes]) => [checkName(key), Uint8Array.from(bytes)] as const);
    for (const [key, bytes] of copies) {
      const source = sourceId("file:" + await hash(encode(key)));
      const checksum = await hash(bytes);
      origin = { source, hash: checksum, format: "unknown", formatVersion: "unknown" };
      if (key === name + ".kicad_pro") {
        const data: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
        if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid project JSON");
        const meta = "meta" in data ? data.meta : undefined;
        if (meta !== undefined && (!meta || typeof meta !== "object" || !("version" in meta) || (meta.version !== 1 && meta.version !== 3))) {
          throw Error("Unsupported project metadata version");
        }
        settings = data;
        origin = { source, hash: checksum, format: "kicad_pro", formatVersion: meta ? String(meta.version) : "implicit" };
      } else {
        const root = parse(bytes);
        if (formats.get(key.split(".").at(-1)!) !== root.tag) throw Error("Resource type mismatch");
        origin = { source, hash: checksum, format: root.tag, formatVersion: checkVersions(root) };
        documents.set(key, { root, origin });
      }
      origins.push(origin);
    }
    function original(key: string) {
      const file = copies.find(([path]) => path === key);
      if (!file) throw Error("Unknown resource");
      return file[1].slice();
    }
    const pcb = documents.get(name + ".kicad_pcb");
    const schematic = name + ".kicad_sch";
    if (!pcb && !documents.has(schematic)) throw Error("No root board or schematic");
    // Include the root selection, even if two tops share exactly the same inventory.
    origins.push({ source: sourceId("selection"), hash: await hash(encode(name)), format: "root", formatVersion: "1" });
    const libs = libraries(documents, diagnostics, aliases);
    if (aliases.size) {
      const bindings = [...aliases].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
      origins.push({ source: sourceId("library-aliases"), hash: await hash(encode(JSON.stringify(bindings))),
        format: "library-aliases", formatVersion: "1" });
    }
    origin = pcb?.origin;
    const layout = pcb && board(pcb, diagnostics);
    const sheets: Sheet[] = [];
    let expandedBytes = 0;
    const active = new Set<string>();
    const paths = new Set<string>();
    async function visit(file: string, instance?: string) {
      const doc = documents.get(checkName(file));
      if (doc?.root.tag !== "kicad_sch") throw Error("Missing authorized sheet resource");
      origin = doc.origin;
      expandedBytes += doc.root.span[1];
      if (expandedBytes > 128 * 1024 * 1024) throw Error("Expanded schematic too large");
      if (active.has(file) || active.size >= 64 || sheets.length >= 4096) throw Error("Cyclic or oversized hierarchy");
      active.add(file);
      const path = instance ?? "/" + requireUuid(doc.root);
      if (paths.has(path)) throw Error("Duplicate sheet path");
      paths.add(path);
      const sheet = readSheet(doc, path, await hash(encode(path)), name, libs, diagnostics);
      sheets.push(sheet);
      for (const child of sheet.sheets) {
        origin = doc.origin;
        await visit(file.slice(0, file.lastIndexOf("/") + 1) + child.file, child.path);
      }
      active.delete(file);
    }
    if (documents.has(schematic)) await visit(schematic);
    const footprintLibraries = new Map(libs.filter(l => l.kind === "footprint").map(l => [l.name, l.members]));
    function checkFootprint(owner: Identity, reference: string | undefined) {
      if (!reference) return;
      const colon = reference.indexOf(":");
      if (colon > 0 && footprintLibraries.get(reference.slice(0, colon))?.has(reference.slice(colon + 1))) return;
      diagnostics.push({ code: "kicad.footprint", severity: "warning", origin: owner.origin,
        ...(owner.id && { object: owner.id }), message: "No authorized footprint member for " + reference,
        remedy: "Check the footprint nickname and supply the corresponding .kicad_mod file." });
    }
    for (const fp of layout?.footprints ?? []) checkFootprint(fp, fp.library);
    for (const sheet of sheets) {
      for (const symbol of sheet.symbols) checkFootprint(symbol, symbol.footprint);
    }
    diagnostics.push({ code: "kicad.projection", severity: "warning",
      message: "Inspection subset only. Verify connectivity and rule checks independently with KiCad." });
    return { ok: true, diagnostics, snapshot: { contractVersion: 1, revision: await revision(ticket, origins),
      origins, data: { original, documents, settings, board: layout, sheets, libraries: libs, access: "inspection" } } };
  } catch (error) {
    return { ok: false, request: ticket, diagnostics: [{ code: "kicad.import", severity: "error",
      message: error instanceof SyntaxError ? "Malformed project JSON" :
        error instanceof Error ? error.message : "Invalid KiCad project", ...(origin && { origin }) }] };
  }
}
