import { sha256, type Terminal } from "../circuit/index.ts";
import type { Compilation } from "../compiler/index.ts";
import { mmToNm, nmToMm as mm, objectId, type ObjectId, type Point } from "../contracts/index.ts";
import type { Form, Project } from "../kicad/index.ts";
import { children, field, need, one, value } from "../kicad/sexpr.ts";
import { geometry, InvalidBoard, type Plan } from "./layout.ts";

export const encode = (s: string) => new TextEncoder().encode(s);
export const format = "20240108";
const xy = (p: Point<"local" | "board">) => mm(p.x) + " " + mm(p.y);

function mapping(message: string): never {
  throw new InvalidBoard("mapping", message,
    "Use one exact project-local member, numbered passive SMD pads and an unambiguous identity for every pad.");
}

// Never collapse physical pads by number. Repeated numbers require distinct
// immutable library UUIDs. A singleton in the compiler catalog has a stable
// logical pad number but no library UUID.
export function bindPads(member: Form, pins: readonly Terminal[]) {
  const pads = children(member, "pad");
  const seen = new Set<string>();
  const bindings = pads.map(pad => {
    const number = value(pad);
    const matches = pins.filter(p => p.number === number);
    if (!number || matches.length !== 1) mapping("Missing or ambiguous pin for pad " + number);
    const uuid = one(pad, "uuid");
    const key = uuid ? value(uuid).toLowerCase() : number;
    if (uuid && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key)) mapping("Invalid pad UUID");
    if (seen.has(key) || (!uuid && pads.some(p => p !== pad && value(p) === number))) {
      mapping("Ambiguous physical pad identity for pin " + number);
    }
    seen.add(key);
    return { pad, key, pin: matches[0]! };
  });
  for (const pin of pins) {
    if (!bindings.some(b => b.pin === pin)) mapping("No physical pad for " + pin.id);
  }
  return bindings;
}

function artwork(pad: Form) {
  const shape = value(pad, 2);
  const at = need(pad, "at"), size = need(pad, "size"), layers = need(pad, "layers");
  const names = layers.items.map((_, i) => value(layers, i));
  if (value(pad, 1) !== "smd" || !["circle", "rect"].includes(shape) ||
      at.items.length !== 2 || size.items.length !== 2 ||
      !["F.Cu F.Mask", "F.Cu F.Paste F.Mask"].includes(names.join(" ")) ||
      children(pad).some(p => !["at", "size", "layers", "uuid"].includes(p.tag))) {
    mapping("Unsupported artwork on pad " + value(pad));
  }
  const local: Point<"local"> = { frame: "local", x: mmToNm(value(at)), y: mmToNm(value(at, 1)) };
  const width = mmToNm(value(size)), height = mmToNm(value(size, 1));
  if (width <= 0 || height <= 0 || (shape === "circle" && width !== height)) mapping("Invalid pad dimensions");
  return { shape, local, width, height, layers: names.map(n => JSON.stringify(n)).join(" ") };
}

export async function render(input: Compilation, project: Project, plan: Plan) {
  const { circuit: d } = input;
  const check = geometry(plan);
  const ids = new Map<ObjectId, string>();
  const used = new Set(input.identities.map(item => item.uuid));
  async function uuid(id: ObjectId) {
    const h = await sha256(encode(JSON.stringify(["zudo-board", 1, d.project, id])));
    const variant = (8 | (parseInt(h[16]!, 16) & 3)).toString(16);
    const u = [h.slice(0, 8), h.slice(8, 12), "8" + h.slice(13, 16),
      variant + h.slice(17, 20), h.slice(20, 32)].join("-");
    if (ids.has(id) || used.has(u)) mapping("Duplicate native identity for " + id);
    used.add(u);
    ids.set(id, u);
    return u;
  }
  const code = (id: string) => d.nets.findIndex(n => n.id === id) + 1;
  const net = (id: string) => `(net ${code(id)} "/${d.nets[code(id) - 1]!.name}")`;
  const lines = [
    `(kicad_pcb (version ${format}) (generator zudo_pcb_gen)`,
    `(general (thickness ${mm(plan.thickness)})) (paper "A4")`,
    `(layers (0 "F.Cu" signal) (31 "B.Cu" signal)
    (34 "B.Paste" user "B.Paste") (35 "F.Paste" user "F.Paste")
    (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")
    (38 "B.Mask" user "B.Mask") (39 "F.Mask" user "F.Mask")
    (44 "Edge.Cuts" user) (49 "F.Fab" user))`,
    '(setup (pad_to_mask_clearance 0))',
    '(net 0 "")', ...d.nets.map(n => net(n.id)),
  ];
  const padCentres = new Map<string, Point<"board">>();
  for (const part of d.components) {
    const symbol = input.identities.find(item => item.id === "component:" + part.id)!;
    const sheetPart = project.sheets[0]!.symbols.find(s => s.uuid === symbol.uuid);
    const library = d.footprints.find(fp => fp.id === part.footprint)!.libraryId;
    if (!sheetPart?.verifiedInstance || sheetPart.reference !== part.ref || sheetPart.footprint !== library ||
        sheetPart.value !== part.value) mapping("Unresolved schematic instance for " + part.id);
    const [nick, name] = library.split(":");
    const member = project.libraries.find(l => l.kind === "footprint" && l.name === nick)?.members.get(name!);
    if (!member || value(member) !== name || field(member, "attr") !== "smd" || field(member, "layer") !== "F.Cu" ||
        children(member).some(n => !["version", "generator", "layer", "descr", "property", "attr", "pad"].includes(n.tag))) {
      mapping("Missing or unsupported footprint " + library);
    }
    const { at, angle } = plan.placements.get(part.id)!;
    const clockwise = angle / 1_000_000;
    const pins = d.connections.filter(p => p.component === part.id);
    const pads: string[] = [];
    for (const { key, pin, pad } of bindPads(member, pins)) {
      const { shape, local, width, height, layers } = artwork(pad);
      const id = objectId("pad:" + part.id + ":" + part.footprint + ":" + key);
      const native = await uuid(id);
      padCentres.set(native, check(id, pin.net, part.id, local, width, height));
      pads.push(`(pad "${pin.number}" smd ${shape} (at ${xy(local)} ${-clockwise}) (size ${mm(width)} ${mm(height)})
      (layers ${layers}) ${net(pin.net)} (pintype "passive") (uuid "${native}"))`);
    }
    const effects = "(effects (font (size 1 1) (thickness 0.15)))";
    lines.push(`(footprint "${library}" (layer "F.Cu") (uuid "${await uuid(objectId("footprint:" + part.id))}")
    (at ${xy(at)} ${-clockwise})
    (property "Reference" "${part.ref}" (at 0 -2 0) (layer "F.SilkS") ${effects})
    (property "Value" "${part.value}" (at 0 2 0) (layer "F.Fab") ${effects})
    (path "/${symbol.uuid}") (attr smd)
    ${pads.join("\n    ")})`);
  }
  lines.push(`(gr_rect (start ${xy(plan.start)}) (end ${xy(plan.end)})
    (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts") (uuid "${await uuid(objectId("outline"))}"))`);
  for (const s of plan.segments) {
    lines.push(`(segment (start ${xy(s.start)}) (end ${xy(s.end)}) (width ${mm(s.width)})
    (layer "${s.layer}") (net ${code(s.net)}) (uuid "${await uuid(objectId("segment:" + s.id))}"))`);
  }
  for (const v of plan.vias) {
    lines.push(`(via (at ${xy(v.at)}) (size ${mm(v.diameter)}) (drill ${mm(v.drill)})
    (layers "F.Cu" "B.Cu") (net ${code(v.net)}) (uuid "${await uuid(objectId("via:" + v.id))}"))`);
  }
  return { text: lines.join("\n  ") + "\n)\n", ids, padCentres };
}
