import {
  readCircuit, prefix, sha256, type LogicalDesign, type SymbolDefinition,
} from "../circuit/index.ts";
import {
  nm, nmToMm, objectId, type Generated, type ObjectId, type Request, type Result, type SourceId,
} from "../contracts/index.ts";
import { footprintFiles } from "./footprints.ts";

export type Output = Readonly<{ name: string; text: string; evidence: Generated }>;
export type Compilation = Readonly<{
  circuit: LogicalDesign;
  identities: readonly Readonly<{ id: ObjectId; uuid: string }>[];
  files: readonly Output[];
}>;

const encode = (text: string) => new TextEncoder().encode(text);
const format = "20231120";
const header = `(version ${format}) (generator zudo_pcb_gen)`;

// UUIDv8 with SHA-256-derived application bits. Never key by reference,
// label, position, array index or source revision.
async function identities(d: LogicalDesign) {
  const ids = [
    objectId("sheet"),
    ...d.components.map(part => objectId("component:" + part.id)),
    ...d.connections.flatMap(pin => [
      pin.id, objectId("wire:" + pin.id), objectId("label:" + pin.id),
    ]),
  ];
  return Promise.all(ids.map(async id => {
    const hex = await sha256(encode(JSON.stringify(["zudo-pcb-gen", 1, d.project, id])));
    const variant = (8 | (parseInt(hex[16]!, 16) & 3)).toString(16);
    const uuid = [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16),
      variant + hex.slice(17, 20), hex.slice(20, 32)].join("-");
    return { id, uuid };
  }));
}

// Integer grid of 1.27 mm. Symbol-local +y is up, sheet +y is down.
// All pins face horizontally on the local x axis.
const mm = (grid: number) => nmToMm(nm(grid * 1_270_000));
const at = (x: number, y: number, angle = 0) => `(at ${mm(x)} ${mm(y)} ${angle})`;
const xy = (x: number, y: number) => `(xy ${mm(x)} ${mm(y)})`;
const font = "(font (size 1.27 1.27))";
const stroke = "(stroke (width 0.254) (type default)) (fill (type none))";
const property = (name: string, text: string, x: number, y: number, hidden = false) =>
  `(property "${name}" "${text}" ${at(x, y)} (effects ${font}${hidden ? " (hide yes)" : ""}))`;
const side = (number: string) => number === "1" ? -1 : 1;

function body(kind: SymbolDefinition["kind"]) {
  switch (kind) {
    case "testpoint":
      return `(circle (center 0 0) (radius 1.27) ${stroke})`;
    case "resistor":
      return `(rectangle (start -2.54 1.016) (end 2.54 -1.016) ${stroke})`;
    case "capacitor":
      return [-1, 1].map(x => `(polyline (pts ${xy(x, -2)} ${xy(x, 2)}) ${stroke})`).join("\n      ");
  }
}

function definition(symbol: SymbolDefinition, embedded: boolean) {
  const { id, kind, pins } = symbol;
  const length = kind === "resistor" ? 2 : 3;
  const lines = pins.map(({ number }) =>
    `(pin passive line ${at(4 * side(number), 0, number === "1" ? 0 : 180)} (length ${mm(length)})
        (name "~" (effects ${font})) (number "${number}" (effects ${font})))`);
  return `(symbol "${embedded ? "Circuit:" : ""}${id}"
    (pin_numbers (hide yes)) (pin_names (hide yes)) (in_bom yes) (on_board yes)
    ${property("Reference", prefix[kind], 0, 4)}
    ${property("Value", kind, 0, -4)}
    ${property("Footprint", "", 0, 0, true)}
    (symbol "${id}_0_1"
      ${body(kind)})
    (symbol "${id}_1_1"
      ${lines.join("\n      ")}))`;
}

function schematic(d: LogicalDesign, uuid: (key: string) => string): string {
  const sheet = uuid("sheet");
  const parts: string[] = [];
  const wiring: string[] = [];
  d.components.forEach((part, i) => {
    // Four columns, eight rows. Reserve space for a label on either side,
    // with no wire or pin shared between cells. Local labels join the stubs.
    const x = 40 + 50 * (i % 4);
    const y = 20 + 14 * Math.floor(i / 4);
    const footprint = d.footprints.find(fp => fp.id === part.footprint)!;
    const pins = d.connections.filter(pin => pin.component === part.id);
    const instances = pins.map(pin => `(pin "${pin.number}" (uuid "${uuid(pin.id)}"))`);
    parts.push(`(symbol (lib_id "Circuit:${part.symbol}") ${at(x, y)} (unit 1)
    (in_bom yes) (on_board yes) (dnp no) (uuid "${uuid("component:" + part.id)}")
    ${property("Reference", part.ref, x, y - 4)}
    ${property("Value", part.value, x, y + 4)}
    ${property("Footprint", footprint.libraryId, x, y, true)}
    ${instances.join("\n    ")}
    (instances (project "${d.project}" (path "/${sheet}" (reference "${part.ref}") (unit 1)))))`);
    for (const pin of pins) {
      const sign = side(pin.number);
      const start = x + sign * 4;
      const end = x + sign * 8;
      const net = d.nets.find(n => n.id === pin.net)!;
      wiring.push(
        `(wire (pts ${xy(start, y)} ${xy(end, y)}) (stroke (width 0) (type default)) (uuid "${uuid("wire:" + pin.id)}"))`,
        `(label "${net.name}" ${at(end, y, sign < 0 ? 180 : 0)} (effects ${font} (justify ${sign < 0 ? "right" : "left"} bottom)) (uuid "${uuid("label:" + pin.id)}"))`,
      );
    }
  });
  return `(kicad_sch ${header} (uuid "${sheet}") (paper "A4")
  (lib_symbols
  ${d.symbols.map(s => definition(s, true)).join("\n  ")})
  ${parts.join("\n  ")}
  ${wiring.join("\n  ")}
  (sheet_instances (path "/" (page "1"))))
`;
}

export async function compileCircuit(ticket: Request, bytes: Uint8Array, source?: SourceId): Promise<Result<Compilation>> {
  const input = await readCircuit(ticket, bytes, source);
  if (!input.ok) return input;
  const { snapshot } = input;
  const circuit = snapshot.data;
  const footprints = footprintFiles(circuit, snapshot.origins[0]!);
  if (!footprints.ok) return { ok: false, request: ticket, diagnostics: [footprints.error] };
  const keys = await identities(circuit);
  const lookup = new Map(keys.map(({ id, uuid }) => [id, uuid]));
  if (lookup.size !== keys.length || new Set(lookup.values()).size !== keys.length) {
    return { ok: false, request: ticket, diagnostics: [{
      code: "compiler.identity", severity: "error", message: "Generated identities collide.",
      remedy: "Choose fresh stable IDs for the affected design.",
    }] };
  }
  const optionsHash = await sha256(encode(JSON.stringify({ format, paper: "A4", columns: 4 })));
  async function file(name: string, text: string): Promise<Output> {
    return { name, text, evidence: {
      input: snapshot.revision, producer: "zudo-pcb-gen", version: "1.1.0",
      optionsHash, outputHash: await sha256(encode(text)),
      mediaType: name.endsWith(".kicad_pro") ? "application/json" : "text/plain;charset=utf-8",
    } };
  }
  const files = await Promise.all([
    file(circuit.project + ".kicad_sch", schematic(circuit, key => lookup.get(objectId(key))!)),
    file("Circuit.kicad_sym", `(kicad_symbol_lib ${header}\n  ${circuit.symbols.map(s => definition(s, false)).join("\n  ")})\n`),
    file("sym-lib-table", '(sym_lib_table (version 7) (lib (name "Circuit")(type "KiCad")(uri "${KIPRJMOD}/Circuit.kicad_sym")(options "")(descr "Generated circuit symbols")))\n'),
    // The matching project activates project-local libraries. Retain default rules.
    file(circuit.project + ".kicad_pro", "{}\n"),
    file("fp-lib-table", footprints.table),
    ...footprints.modules.map(({ name, text }) => file(name, text)),
  ]);
  return { ok: true, diagnostics: footprints.diagnostics, snapshot: {
    ...snapshot, data: { circuit, identities: keys, files },
  } };
}
