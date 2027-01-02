// Node only. Minimal synthetic recipes for the consumer findings #82 to #86.
// Everything derives from the inventoried divider. No consumer data is copied.
import { example } from "../board-generator/examples.ts";
import { encode } from "./check.ts";
import { divider } from "./examples.ts";

// Inputs are deliberately broken below, so these views stay structural.
type Row = Record<string, unknown> & { id: string };
export type Draft = {
  manifest: Record<string, unknown> & { sheets: Row[] };
  circuit: Record<string, unknown> & { components: Row[]; nets: (Row & { terminals: unknown[] })[] };
  layout: Record<string, unknown> & { placements: Record<string, unknown>[]; segments: Row[]; vias: Row[] };
};
export type Input = ReturnType<typeof divider>;

const text = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

// Apply one named change to a fresh, valid single-board project.
export function changed(change: (draft: Draft) => void): Input {
  const { manifestBytes, resources } = divider();
  const draft: Draft = { manifest: text(manifestBytes), circuit: text(resources.get("circuits/divider.json")!),
    layout: text(resources.get("boards/front/board.json")!) };
  change(draft);
  return { manifestBytes: encode(draft.manifest), resources: new Map([
    ["circuits/divider.json", encode(draft.circuit)], ["boards/front/board.json", encode(draft.layout)]]) };
}

// One circuit, board and sheet per ID, all in the order given. The upper
// resistor has a different value on each, so a mix-up is visible (#83).
export function separateBoards(ids: readonly string[] = ["in", "out", "own"]): Input {
  const resources = new Map<string, Uint8Array>();
  const { circuit, layout } = example("divider");
  ids.forEach((id, i) => {
    const source = text(circuit) as Draft["circuit"];
    source.project = id;
    source.components.find(c => c.id === "upper")!.value = (i + 1) + "k";
    resources.set("circuits/" + id + ".json", encode(source));
    resources.set("boards/" + id + "/board.json", encode(layout));
  });
  const parts = ["upper", "lower", "input", "return", "tap"];
  return { resources, manifestBytes: encode({ version: 1, product: "separate",
    circuits: ids.map(id => ({ id, file: "circuits/" + id + ".json" })),
    blocks: ids.map(id => ({ id, circuit: id, board: id })),
    sheets: ids.map(id => ({ id, title: "Sheet " + id, parts: parts.map(p => id + ":" + p) })),
    boards: ids.map(id => ({ id, file: "boards/" + id + "/board.json" })) }) };
}

const segment = (id: string, net: string, start: string[], end: string[]) =>
  ({ id, net, layer: "F.Cu", start, end, width: "0.32" });
const diagonal = (d: Draft) => { d.layout.segments.find(s => s.id === "feed")!.end = ["115.5", "72"]; };

// Invalid on purpose. `wanted` lists what an author needs to find the mistake (#82).
export const mistakes: { name: string; wanted: string[]; change: (draft: Draft) => void }[] = [
  { name: "comma in a sheet title", wanted: ["title", "sheets"],
    change: d => { d.manifest.sheets = [{ id: "main", title: "ERROR, the distance", parts: ["stage:upper"] }]; } },
  { name: "numeric coordinate", wanted: ["placements[0].at"],
    change: d => { d.layout.placements[0]!.at = [5.5, 2]; } },
  { name: "diagonal segment", wanted: ["feed"], change: diagonal },
  { name: "unsupported rotation", wanted: ["upper", "clockwise"],
    change: d => { d.layout.placements.find(p => p.component === "upper")!.clockwise = 45; } },
  { name: "two nets cross", wanted: ["ground", "middle", "F.Cu", "120", "71"],
    change: d => { d.layout.segments.push(segment("extra", "ground", ["120", "65"], ["120", "77"])); } },
  { name: "non-ASCII value", wanted: ["components", "4.7k"],
    change: d => { d.circuit.components[0]!.value = "10k\u03a9"; } },
  { name: "net with one terminal", wanted: ["nets", "2 to 64"],
    change: d => { d.circuit.nets.find(n => n.id === "ground")!.terminals.pop(); } },
  { name: "net ID used by a part", wanted: ["nets", "components"],
    change: d => {
      d.circuit.nets.find(n => n.id === "ground")!.id = "lower";
      d.layout.segments.find(s => s.net === "ground")!.net = "lower";
    } },
  { name: "two independent mistakes", wanted: ["feed", "tap"],
    change: d => { diagonal(d); d.layout.placements.find(p => p.component === "tap")!.at = ["200", "87"]; } },
];

// Valid boards. Each isolates one notice that the author asks for (#85).
// `about` lists the copper IDs that a useful warning can point to.
const ask = (d: Draft, notices: unknown) => { d.manifest.settings = { notices }; };
export const cautions: { name: string; about: string[]; change: (draft: Draft) => void }[] = [
  // The spur starts in the input pad. Its end stops 0.01 mm before `stub`.
  { name: "near-touching tracks", about: ["near", "stub"],
    change: d => { ask(d, { spacing: "0.1" }); d.layout.segments.push(
    segment("spur", "supply", ["107", "71"], ["107", "84"]),
    segment("near", "supply", ["107", "84"], ["124.67", "84"])); } },
  { name: "loose track", about: ["loose"], change: d => {
    ask(d, { looseCopper: true });
    d.layout.segments.push(segment("loose", "ground", ["105", "92"], ["115", "92"])); } },
  { name: "via in pad", about: ["inpad"], change: d => {
    ask(d, { viaInPad: true });
    d.layout.vias.push({ id: "inpad", net: "supply", at: ["107", "71"], diameter: "1", drill: "0.5" }); } },
];

// Display names only. The net ID stays `supply` (#86).
export const supplyNames = ["3V2", "5V", "+12V", "+REF"];
export const named = (name: string) =>
  changed(d => { d.circuit.nets.find(n => n.id === "supply")!.name = name; });
