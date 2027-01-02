import { sha256, type LogicalDesign } from "../circuit/index.ts";
import { compileCircuit, type Compilation, type Output } from "../compiler/index.ts";
import {
  digest, request, revision, sameRevision, sourceId, type Diagnostic, type Digest, type ObjectId, type Origin,
  type Request, type Result, type Revision, type Snapshot,
} from "../contracts/index.ts";
import { compareTerminals, importProject, type Board } from "../kicad/index.ts";
import { InvalidBoard, validate, type Layout, type Placement } from "./layout.ts";
import { encode, format, render } from "./render.ts";

export type { Layout, Placement } from "./layout.ts";

// The host retains this independently at acceptance, before later reads of
// author files. A PCB alone cannot identify the logical pin bindings.
export type Receipt = Readonly<{
  revision: Revision;
  origins: readonly Origin[];
  outputHash: Digest;
}>;

export type Generation = Readonly<{
  compilation: Compilation;
  layout: Layout;
  identities: ReadonlyMap<ObjectId, string>;
  pcb: Output;
  board: Board;
  receipt: Receipt;
  previousRevision: Revision | null;
}>;

export type Previous = Readonly<{
  circuit: Uint8Array;
  layout: Layout;
  pcb: Uint8Array;
  receipt: Receipt;
}>;

function failure(ticket: Request, error: unknown, origin?: Origin): Result<Generation> {
  if (!(error instanceof InvalidBoard)) throw error;
  const diagnostic = ({ code, message, remedy }: InvalidBoard): Diagnostic => ({
    severity: "error", code, message, remedy, ...(origin && code !== "board.layout" && { origin }),
  });
  return { ok: false, request: ticket, diagnostics: [diagnostic(error), ...error.related.map(diagnostic)] };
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

async function build(input: Snapshot<Compilation>, layout: Layout, previous?: Receipt): Promise<Result<Generation>> {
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
  const history: Origin[] = previous ? [
    { source: sourceId("prior-pcb"), hash: previous.outputHash, format: "kicad_pcb", formatVersion: format },
    { source: sourceId("prior-input"), hash: previous.revision.manifest, format: "manifest", formatVersion: "1" },
  ] : [];
  const origins: Origin[] = [...input.origins, ...resources.snapshot.origins, ...history,
    { source: sourceId("layout"), format: "board-layout", formatVersion: "1", hash: optionsHash }];
  const rev = await revision(ticket, origins);
  const pcb: Output = { name, text, evidence: {
    input: rev, optionsHash, outputHash: await sha256(bytes), producer: "zudo-board-generator",
    version: "1.0.0", mediaType: "text/plain;charset=utf-8",
  } };
  const receipt = Object.freeze({ revision: rev, outputHash: pcb.evidence.outputHash,
    origins: Object.freeze(origins.map(o => Object.freeze({ ...o }))) });
  return { ok: true, snapshot: { contractVersion: 1, revision: rev, origins,
    data: { compilation: data, layout, identities: ids, pcb, board, receipt,
      previousRevision: previous?.revision ?? null } },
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

function stale(): never {
  throw new InvalidBoard("receipt", "The prior inputs do not match an accepted board revision.",
    "Restore the saved receipt and its exact circuit and layout. If missing, review a fresh export separately.");
}

async function verifyReceipt(ticket: Request, saved: Receipt, circuit: Uint8Array<ArrayBuffer>, layout: Layout) {
  try {
    const receipt = structuredClone(saved);
    if (receipt?.revision?.project !== ticket.project || !Array.isArray(receipt.origins) ||
        receipt.origins.length > 64) stale();
    const accepted = await revision(receipt.revision, receipt.origins);
    if (!sameRevision(accepted, receipt.revision)) stale();
    const hashes = new Map(receipt.origins.map(o => [o.source, o.hash]));
    if (hashes.get(sourceId("circuit.json")) !== await sha256(circuit) ||
        hashes.get(sourceId("layout")) !== await sha256(encode(JSON.stringify(layout)))) stale();
    return { revision: accepted, origins: receipt.origins, outputHash: digest(receipt.outputHash) };
  } catch { return stale(); }
}

export async function updateBoard(
  ticket: Request, circuit: Uint8Array, previous: Previous, additions: readonly Placement[] = [],
): Promise<Result<Generation>> {
  const current = request(ticket.project, ticket.epoch, ticket.sequence);
  try {
    if (circuit.length > 262144 || previous.circuit.length > 262144 || previous.pcb.length > 1024 * 1024 ||
        !Array.isArray(additions) || additions.length > 32) {
      throw new InvalidBoard("update", "Invalid update inputs.", "Supply a small v1 design and new placements.");
    }
    const next = new Uint8Array(circuit);
    const boardBytes = new Uint8Array(previous.pcb);
    const extra = snapshotLayout(additions);
    const oldCircuit = new Uint8Array(previous.circuit);
    const oldLayout = snapshotLayout(previous.layout);
    const accepted = await verifyReceipt(current, previous.receipt, oldCircuit, oldLayout);
    const replay = await generateBoard(current, oldCircuit, oldLayout);
    if (!replay.ok) return replay;
    // Replay rebuilds the resource inventory but has no knowledge of earlier
    // updates. Include the retained history only when checking that inventory.
    const history = accepted.origins.filter(o => o.source === "prior-pcb" || o.source === "prior-input");
    const rebuilt = await revision(accepted.revision, [...replay.snapshot.origins, ...history]);
    if (!sameRevision(accepted.revision, rebuilt)) stale();
    const prior = replay.snapshot.data;
    const hash = await sha256(boardBytes);
    if (hash !== accepted.outputHash || hash !== prior.pcb.evidence.outputHash) {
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
    return await build(result.snapshot, { ...layout, placements: [...retained, ...extra] }, accepted);
  } catch (error) { return failure(current, error); }
}
