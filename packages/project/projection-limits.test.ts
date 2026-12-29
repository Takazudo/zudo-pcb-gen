import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { encode } from "./check.ts";
import { compileProject, ProjectError, readProject, readView, toView } from "./index.ts";

// Every link in a ring uses two real pins. Splitting a link for Circuit 2
// leaves two explicit unresolved nets without adding any surrogate parts.
function ring(project: string, size: number, { first = "r0", split = 0, version = "1" } = {}) {
  const components = Array.from({ length: size }, (_, i) => ({
    id: i ? "r" + i : first, ref: "R" + (i + 1), symbol: "res", footprint: "chip", value: "1k",
  }));
  const nets = components.flatMap(({ id }, i) => {
    const terminals = [{ component: id, pin: "b" }, { component: components[(i+1)%size]!.id, pin: "a" }];
    if (i < split) return terminals.map((terminal, j) => ({
      id: "u" + (2*i+j), name: "U" + (2*i+j), terminals: [terminal], status: "unresolved",
    }));
    return [{ id: "n" + i, name: "N" + i, terminals }];
  });
  return { version, project, components, nets, constraints: [],
    symbols: [{ id: "res", kind: "resistor", pins: [
      { id: "a", number: "1", type: "passive" }, { id: "b", number: "2", type: "passive" },
    ] }],
    footprints: [{ id: "chip", libraryId: "ZudoSynthetic:R_Wide", pads: ["1","2"] }] };
}

type Block = { id: string; circuit: string; board?: string };
function load(definitions: ReturnType<typeof ring>[], blocks: Block[], layout?: unknown) {
  const resources = new Map<string, Uint8Array>();
  const circuits = definitions.map(d => {
    const file = "circuits/" + d.project + ".json";
    resources.set(file, encode(d));
    return { id: d.project, file };
  });
  const boards = [];
  if (layout) {
    const file = "boards/front/board.json";
    resources.set(file, encode(layout));
    boards.push({ id: "front", file });
  }
  return readProject(encode({ version: layout ? 1 : 2, product: "limits", circuits, blocks, boards, sheets: [] }), resources);
}

function board(extra = false, first = "r0") {
  const left = ring("left", 16, { first });
  const right = ring("right", 16);
  for (const [i, part] of right.components.entries()) part.ref = "R" + (17+i);
  // The extra resistor is parallel to r0. Keep the projected net count at 32.
  if (extra) {
    right.components.push({ ...right.components[0]!, id: "extra", ref: "R33" });
    right.nets[0]!.terminals.push({ component: "extra", pin: "b" });
    right.nets[15]!.terminals.push({ component: "extra", pin: "a" });
  }
  const definitions = [left, right];
  const blocks = definitions.map(d => ({ id: d.project, circuit: d.project, board: "front" }));
  const placements = definitions.flatMap(d => d.components.map(c => d.project + ":" + c.id))
    .map((component, i) => ({ component, clockwise: 0, at: [String(105 + 10*(i%8)), String(65 + 7*Math.floor(i/8))] }));
  return load(definitions, blocks, { version: 1, outline: { start: ["100","60"], end: ["180","100"] },
    stackup: { layers: ["F.Cu","B.Cu"], thickness: "1.6" }, placements, segments: [], vias: [] });
}

function failure(t: TestContext, source: string, code = "project.invalid") {
  return (error: unknown) => {
    if (!(error instanceof ProjectError)) return false;
    const d = error.diagnostic;
    t.diagnostic(d.code + " at " + d.origin?.source + ": " + d.message);
    return d.code === code && d.origin?.source === source;
  };
}

test("32 assigned parts preserve 32 scoped nets despite repeated labels; a 33rd part fails projection", async t => {
  const view = readView(encode(toView(await compileProject(await board()))));
  assert.equal(view.inventory.length, 32);
  assert.equal(view.signals.length, 32);
  const design = view.boards[0]!;
  assert.equal(new Set(design.names.map(n => n.name)).size, 32);
  assert.deepEqual(view.nets.filter(n => n.name === "N0").map(n => n.id).sort(),
    ["net:front:left:n0", "net:front:right:n0"]);
  assert.ok(design.nets.every(n => n.groups.length === 2));
  await assert.rejects(compileProject(await board(true)), failure(t, "board:front"));
});

test("the reversible block prefix counts toward the projected 32-character ID", async t => {
  const first = "r".repeat(32 - "b4-left-".length);
  const snapshot = await compileProject(await board(false, first));
  assert.equal(snapshot.data.boards[0]!.projection.reverse.get("b4-left-" + first), "left:" + first);
  await assert.rejects(compileProject(await board(false, first + "x")), failure(t, "board:front"));
});

test("Circuit 2 counts unresolved and complete nets together at 32 and 33", async t => {
  // A complete Circuit 1 board only has 64 pins, so 33 two-terminal
  // nets cannot isolate this limit. Keep all 34 logical pins fixed here.
  const logical = (split: number) => load([ring("draft", 17, { version: "2", split })],
    [{ id: "draft", circuit: "draft" }]);
  const view = readView(encode(toView(await compileProject(await logical(15)))));
  assert.equal(view.nets.length, 32);
  assert.equal(view.diagnostics.filter(d => d.code === "project.intent.unresolved").length, 30);
  assert.equal(view.inventory.length, 0);
  await assert.rejects(logical(16), failure(t, "circuit:draft", "circuit.shape"));
});

test("reused definitions count once per occurrence at 256 and 257 parts", async t => {
  const expanded = (last: number) => load([ring("base", 16, { version: "2" }), ring("tail", last, { version: "2" })],
    Array.from({ length: 16 }, (_, i) => ({ id: "block" + i, circuit: i === 15 ? "tail" : "base" })));
  const view = readView(encode(toView(await compileProject(await expanded(16)))));
  assert.equal(view.parts.length, 256);
  assert.equal(new Set(view.parts.map(p => p.id)).size, 256);
  await assert.rejects(compileProject(await expanded(17)), failure(t, "manifest"));
});
