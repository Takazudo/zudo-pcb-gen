import { readCircuit, sha256 } from "../circuit/index.ts";
import { projectId, request, revision, sourceId, type Origin, type Request } from "../contracts/index.ts";
import { readAssembly, readLink, vector } from "./assembly.ts";
import { accept, at, byId, check, fields, freeze, id, list, match, member, parse, ref, scope, title, unique } from "./check.ts";

function block(input: unknown) {
  const b = fields(input, "id circuit", "board refs assignments ports");
  function overrides<T>(input: unknown, read: (v: unknown) => T) {
    if (input === undefined) return [];
    check(input && typeof input === "object" && !Array.isArray(input), "Invalid overrides");
    return Object.entries(input).map(([key, value]) => ({ id: id(key), value: read(value) }));
  }
  const ports = list(b.ports === undefined ? [] : b.ports, 32, v => {
    const p = fields(v, "id component pin net");
    return { id: id(p.id), component: id(p.component), pin: id(p.pin), net: id(p.net) };
  });
  return { id: scope(b.id), circuit: id(b.circuit), board: b.board === undefined ? null : scope(b.board),
    refs: overrides(b.refs, ref), assignments: overrides(b.assignments, v => v === null ? null : scope(v)),
    ports: ports.sort(byId) };
}

export function sheet(input: unknown) {
  const s = fields(input, "id parts", "title");
  const parts = list(s.parts, 256, member, 1);
  unique(parts, "sheet component");
  return { id: scope(s.id), title: s.title === undefined ? scope(s.id) : title(s.title), parts };
}
export type Sheet = ReturnType<typeof sheet>;

function manifest(input: unknown) {
  const m = fields(input, "version product circuits blocks sheets boards", "assembly settings links");
  check(m.version === 1, "Unsupported project version");
  const product = projectId(id(m.product));
  const circuits = list(m.circuits, 32, v => {
    const c = fields(v, "id file");
    return { id: id(c.id), file: match(c.file, /^circuits\/[a-z][a-z0-9-]{0,31}\.json$/) };
  }, 1).sort(byId);
  const boards = list(m.boards, 16, v => {
    const b = fields(v, "id file");
    const design = scope(b.id);
    check(b.file === "boards/" + design + "/board.json", "Expected board resource for " + design);
    return { id: design, file: b.file };
  }).sort(byId);
  const blocks = list(m.blocks, 32, block, 1).sort(byId);
  const sheets = list(m.sheets, 64, sheet);
  const links = list(m.links === undefined ? [] : m.links, 128, readLink).sort(byId);
  for (const rows of [circuits, boards, blocks, sheets, links]) unique(rows.map(r => r.id), "declaration");
  unique(circuits.map(c => c.file), "resource");
  check(m.assembly === undefined || m.assembly === "assembly.json", "Unsupported assembly resource");
  const settings = m.settings === undefined ? {} : fields(m.settings, "models");
  const models = list("models" in settings ? settings.models : [], 256, v => {
    const model = fields(v, "part library size");
    const size = vector(model.size, true);
    check(size.every(n => n > 0 && n <= 100_000_000), "Invalid envelope size");
    return { part: member(model.part), library: match(model.library, /^ZudoSynthetic:[A-Za-z0-9_]{1,40}$/), size };
  });
  unique(models.map(x => x.part), "model");
  return { product, circuits, boards, blocks, sheets, links, assembly: m.assembly, models };
}

function copy(input: Uint8Array | undefined, source: string) {
  check(input instanceof Uint8Array, "Missing declared resource " + source);
  check(input.byteLength <= 262144, "Resource too large " + source);
  return new Uint8Array(input);
}

async function origin(key: string, format: string, bytes: Uint8Array<ArrayBuffer>): Promise<Origin> {
  return { source: sourceId(key), format, formatVersion: "1", hash: await sha256(bytes) };
}

// No filesystem resolution or enumeration. Snapshot all referenced bytes
// synchronously so a new host read cannot tear the current request.
export async function readProject(manifestBytes: Uint8Array, resources: ReadonlyMap<string, Uint8Array>, ticket?: Request) {
  const bytes = copy(manifestBytes, "manifest");
  const root = origin("manifest", "zpg", bytes);
  function capture() {
    const m = manifest(parse(bytes));
    const current = request(m.product, ticket?.epoch ?? 0, ticket?.sequence ?? 0);
    check(!ticket || ticket.project === current.project, "Wrong project for request");
    const resource = (row: { file: string; id: string }) => ({ id: row.id, bytes: copy(resources.get(row.file), row.file) });
    return { m, current, circuits: m.circuits.map(resource), boards: m.boards.map(resource),
      assembly: m.assembly && copy(resources.get(m.assembly), m.assembly) };
  }
  let input: ReturnType<typeof capture>;
  try { input = capture(); }
  catch (error) { return at(await root, (): never => { throw error; }); }
  const { m, current } = input;
  const origins = [await root];
  const circuits = [];
  for (const { id, bytes } of input.circuits) {
    const source = await origin("circuit:" + id, "circuit-json", bytes);
    origins.push(source);
    const local = request(projectId(id), current.epoch, current.sequence);
    const data = await at(source, async () => accept(await readCircuit(local, bytes, source.source)).data);
    circuits.push({ id, data, source });
  }
  const boards = [];
  for (const { id, bytes } of input.boards) {
    const source = await origin("board:" + id, "board-layout", bytes);
    origins.push(source);
    boards.push({ id, data: await at(source, () => parse(bytes)), source });
  }
  let assembly = null;
  if (input.assembly) {
    const bytes = input.assembly;
    const source = await origin("assembly", "assembly", bytes);
    origins.push(source);
    assembly = await at(source, () => readAssembly(parse(bytes), true));
  }
  return freeze({ ...m, circuits, boards, assembly, origins, revision: await revision(current, origins) });
}

export type Project = Awaited<ReturnType<typeof readProject>>;
