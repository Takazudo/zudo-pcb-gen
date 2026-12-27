import { sha256, type LogicalDesign } from "../circuit/index.ts";
import { compileCircuit, type Compilation, type Output } from "../compiler/index.ts";
import {
  request, revision, sourceId, type Diagnostic, type ObjectId, type Origin,
  type Request, type Result, type Snapshot,
} from "../contracts/index.ts";
import { compareTerminals, importProject, type Board } from "../kicad/index.ts";
import { InvalidBoard, validate, type Layout, type Placement } from "./layout.ts";
import { encode, format, render } from "./render.ts";

export type { Layout, Placement } from "./layout.ts";

export type Generation = Readonly<{
  compilation: Compilation;
  layout: Layout;
  identities: ReadonlyMap<ObjectId, string>;
  pcb: Output;
  board: Board;
}>;

export type Previous = Readonly<{
  circuit: Uint8Array;
  layout: Layout;
  pcb: Uint8Array;
}>;

function failure(ticket: Request, error: unknown, origin?: Origin): Result<Generation> {
  if (!(error instanceof InvalidBoard)) throw error;
  return { ok: false, request: ticket, diagnostics: [{
    severity: "error", code: error.code, message: error.message, remedy: error.remedy,
    ...(origin && { origin }),
  }] };
}

function snapshotLayout<T extends Layout | readonly Placement[]>(layout: T): T {
  try { return structuredClone(layout); }
  catch { throw new InvalidBoard("layout", "Invalid layout data.", "Pass a plain v1 layout object."); }
}

function unsupported(warning: Diagnostic): never {
  throw new InvalidBoard("library", warning.message,
    "Select a matching, bundled ZudoSynthetic member. External libraries cannot be resolved here.");
}

function inconsistent(what: string): never {
  throw new InvalidBoard("readback", "Generated board disagrees with " + what + ".",
    "Keep the previous snapshot and check the compiler and adapter versions.");
}

async function build(input: Snapshot<Compilation>, layout: Layout, history: Origin[] = []): Promise<Result<Generation>> {
  const { data, revision: ticket } = input;
  const d = data.circuit;
  const plan = validate(layout, d);
  const files = new Map(data.files.map(file => [file.name, encode(file.text)]));
  const resources = await importProject(ticket, d.project, files);
  if (!resources.ok) return resources;
  for (const warning of resources.diagnostics) {
    if (warning.code !== "kicad.projection") unsupported(warning);
  }
  const { text, ids, padCentres } = await render(data, resources.snapshot.data, plan);
  const name = d.project + ".kicad_pcb";
  const bytes = encode(text);
  files.set(name, bytes);
  const readback = await importProject(ticket, d.project, files);
  if (!readback.ok) return readback;
  const board = readback.snapshot.data.board;
  if (!board || readback.diagnostics.some(w => w.code !== "kicad.projection")) inconsistent("the project");
  const terminals = d.connections.map(t => ({
    ref: d.components.find(c => c.id === t.component)!.ref, pin: t.number,
    net: "/" + d.nets.find(n => n.id === t.net)!.name,
  }));
  const differences = compareTerminals(board, { parts: [], terminals });
  if (differences.extra.length || differences.missing.length) inconsistent("schematic terminals");
  const pads = board.footprints.flatMap(f => f.pads);
  if (pads.length !== padCentres.size || pads.some(p => {
    const expected = padCentres.get(p.uuid!);
    return !expected || expected.x !== p.centre.x || expected.y !== p.centre.y;
  })) inconsistent("physical pad positions");

  const optionsHash = await sha256(encode(JSON.stringify(layout)));
  const origins: Origin[] = [...input.origins, ...resources.snapshot.origins, ...history,
    { source: sourceId("layout"), format: "board-layout", formatVersion: "1", hash: optionsHash }];
  const rev = await revision(ticket, origins);
  const pcb: Output = { name, text, evidence: {
    input: rev, optionsHash, outputHash: await sha256(bytes), producer: "zudo-board-generator",
    version: "1.0.0", mediaType: "text/plain;charset=utf-8",
  } };
  return { ok: true, snapshot: { contractVersion: 1, revision: rev, origins,
    data: { compilation: data, layout, identities: ids, pcb, board } },
    diagnostics: [{
      severity: "warning", code: "board.unverified",
      message: "Connectivity assignments only. Manual copper may be incomplete or violate rules.",
      remedy: "Run independent native ERC, DRC, schematic parity and netlist comparison before accepting.",
    }] };
}

async function compile(ticket: Request, bytes: Uint8Array) {
  const result = await compileCircuit(ticket, bytes);
  if (result.ok && result.diagnostics.length) unsupported(result.diagnostics[0]!);
  return result;
}

export async function generateBoard(
  ticket: Request, circuit: Uint8Array, layout: Layout,
): Promise<Result<Generation>> {
  const current = request(ticket.project, ticket.epoch, ticket.sequence);
  let origin: Origin | undefined;
  try {
    const copy = snapshotLayout(layout);
    const input = await compile(current, circuit);
    if (!input.ok) return input;
    origin = input.snapshot.origins[0];
    return await build(input.snapshot, copy);
  } catch (error) { return failure(current, error, origin); }
}

// Stable terminal membership, logical-to-physical binding and exact selected
// library member determine whether copper can survive a schematic change.
// Display references, values, net names and transient numeric codes do not.
function binding(d: LogicalDesign, net: string) {
  return JSON.stringify(d.connections.filter(t => t.net === net).map(t => {
    const c = d.components.find(part => part.id === t.component)!;
    const fp = d.footprints.find(item => item.id === c.footprint)!;
    return [t.id, t.number, fp.id, fp.libraryId];
  }));
}

export async function updateBoard(
  ticket: Request, circuit: Uint8Array, previous: Previous, additions: readonly Placement[] = [],
): Promise<Result<Generation>> {
  const current = request(ticket.project, ticket.epoch, ticket.sequence);
  try {
    if (circuit.length > 262144 || previous.pcb.length > 1024 * 1024 ||
        !Array.isArray(additions) || additions.length > 32) {
      throw new InvalidBoard("update", "Invalid update inputs.", "Supply a small v1 design and new placements.");
    }
    const next = new Uint8Array(circuit);
    const boardBytes = new Uint8Array(previous.pcb);
    const extra = snapshotLayout(additions);
    const replay = await generateBoard(current, previous.circuit, previous.layout);
    if (!replay.ok) return replay;
    const prior = replay.snapshot.data;
    const hash = await sha256(boardBytes);
    if (hash !== prior.pcb.evidence.outputHash) {
      throw new InvalidBoard("diverged", "Previous PCB differs from the supplied design and layout.",
        "Keep the edited PCB. Reconcile changes in the author inputs before regenerating.");
    }
    const result = await compile(current, next);
    if (!result.ok) return result;
    const design = result.snapshot.data.circuit;
    const old = prior.compilation.circuit;
    const { layout } = prior;
    const nets = new Set([...layout.segments, ...layout.vias].map(c => c.net));
    for (const id of nets) {
      if (binding(old, id) !== binding(design, id)) {
        throw new InvalidBoard("routed-net", "Changed terminal or footprint on routed net " + id + ".",
          "Review affected copper and supply an explicit revised layout for a fresh export.");
      }
    }
    const retained = layout.placements.filter(p => design.components.some(c => c.id === p.component));
    return await build(result.snapshot, { ...layout, placements: [...retained, ...extra] }, [
      { source: sourceId("prior-pcb"), hash, format: "kicad_pcb", formatVersion: format },
      { source: sourceId("prior-input"), hash: replay.snapshot.revision.manifest, format: "manifest", formatVersion: "1" },
    ]);
  } catch (error) { return failure(current, error); }
}
