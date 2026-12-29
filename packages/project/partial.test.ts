import assert from "node:assert/strict";
import test from "node:test";
import { compileProject, ProjectError, readProject, readView, toView, type ViewV2 } from "./index.ts";
import { encode } from "./check.ts";
import { divider, twoBoard } from "./examples.ts";

const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
const file = "circuits/logical.json", front = "boards/front/board.json";
const key = "net:_:draft:supply", pin = "pin:draft:upper:res:a";
function mixed(recipe = divider) {
  const { manifestBytes, resources } = recipe();
  const manifest = decode(manifestBytes);
  manifest.version = 2;
  manifest.circuits.push({ id: "logical", file });
  const block = { id: "draft", circuit: "logical" };
  manifest.blocks.push(block);
  const complete = { ...decode(resources.get("circuits/divider.json")!), project: "logical", version: "2" };
  const d = structuredClone(complete);
  d.components.splice(2, 1);
  d.nets[0].terminals.shift();
  d.nets[0].status = "unresolved";
  const build = async () => {
    resources.set(file, encode(d));
    return compileProject(await readProject(encode(manifest), resources));
  };
  const view = async () => {
    const data = readView(encode(toView(await build())));
    assert.equal(data.version, 2);
    return data;
  };
  return { manifest, resources, complete, d, build, view };
}

test("mixed projects keep v1 board and assembly evidence and no v2 physical artifacts", async () => {
  const p = mixed(twoBoard);
  const snapshot = await p.build();
  const { manifestBytes, resources } = twoBoard();
  const legacy = toView(await compileProject(await readProject(manifestBytes, resources)));
  assert.equal(legacy.version, 1);
  assert(!("circuits" in legacy));
  assert.deepEqual(snapshot.origins.map(o => [o.source, o.formatVersion]), [
    ["manifest","2"], ["circuit:divider","1"], ["circuit:logical","2"],
    ["board:core","1"], ["board:front","1"], ["assembly","1"],
  ]);
  const v = await p.view();
  assert.deepEqual(v.boards, legacy.boards);
  assert.deepEqual(v.inventory, legacy.inventory);
  assert.deepEqual(v.links, legacy.links);
  assert.deepEqual(v.assembly, legacy.assembly);
  assert.deepEqual(snapshot.data.unassigned, []);
  assert.deepEqual(snapshot.data.logicalOnly, [{ block: "draft", diagnostics: [] }]);
  assert.equal(v.parts.length, legacy.parts.length + 4);
  assert.deepEqual(v.nets.filter(n => n.status), [
    { id: key, board: null, sources: ["draft:supply"], name: "IN", status: "unresolved" },
  ]);
  assert.deepEqual(v.diagnostics.filter(d => d.category === "intent"), [
    { category: "intent", code: "project.intent.unresolved", object: key, severity: "warning" },
  ]);
  assert(v.reverse.filter(r => r.part.startsWith("draft:")).every(r => r.pins.every(t => !t.pads.length)));
  assert.deepEqual(v.sheets.flatMap(s => s.wires).find(w => w.net === "signal:draft:supply")!.taps, [pin]);
});

test("repeated definitions keep distinct stable identities through rename, reorder and resolution", async () => {
  const p = mixed();
  p.manifest.blocks.push({ id: "other", circuit: "logical" });
  const first = await p.view();
  assert.equal(first.nets.filter(n => n.status).length, 2);
  p.d.nets[0].name = "NEW";
  p.d.components[0].ref = "R88";
  p.d.nets.reverse();
  p.d.components.reverse();
  p.manifest.blocks.reverse();
  const renamed = await p.view();
  assert.deepEqual(renamed.objects, first.objects);
  assert.equal(renamed.nets.find(n => n.id === key)!.name, "NEW");
  Object.assign(p.d, p.complete);
  const fixed = await p.view();
  assert(!fixed.diagnostics.some(d => d.category === "intent"));
  assert(!fixed.nets.some(n => n.status));
  for (const v of [first, renamed, fixed]) {
    const known = v.parts.flatMap(p => p.pins).find(t => t.id === pin)!;
    assert.equal(known.net, key);
    assert.equal(known.signal, "signal:draft:supply");
  }
});

test("both views preserve legitimate local singletons on complete v1 signals and single-pin sheets", async () => {
  const p = mixed();
  p.manifest.blocks.pop();
  p.manifest.circuits.pop();
  p.manifest.blocks[0].assignments = { tap: null };
  p.manifest.sheets.push({ id: "one", parts: ["stage:tap"] });
  const layout = decode(p.resources.get(front)!);
  layout.placements = layout.placements.filter((r: {component:string}) => r.component !== "tap");
  p.resources.set(front, encode(layout));
  const v = await p.view();
  assert.equal(v.sheets[0]!.wires[0]!.taps.length, 1);
  assert(v.nets.some(n => n.id === "net:_:stage:middle"));
  assert(!v.nets.some(n => n.status));
  assert(!v.diagnostics.some(d => d.category === "intent"));
  assert.equal(v.parts.flatMap(p => p.pins).filter(p => p.source === "stage:middle").length, 3);
  p.manifest.version = 1;
  const legacy = readView(toView(await p.build()));
  assert.equal(legacy.version, 1);
  assert.deepEqual(legacy.nets, v.nets);
  assert.deepEqual(legacy.sheets, v.sheets);
});

test("reject v2 physical assignments, ports, models, routes, unresolved unused definitions and incompatible libraries", async () => {
  for (const change of [
    p => { p.manifest.version = 1; },
    p => { p.manifest.blocks[1].board = "front"; },
    p => { p.manifest.blocks[1].assignments = { lower: "front" }; },
    p => { p.manifest.blocks[1].ports = [{ id:"out", component:"tap", pin:"tip", net:"middle" }]; },
    p => { p.manifest.settings = { models: [{part:"draft:upper",library:"ZudoSynthetic:R_Wide",size:["1","1","1"]}] }; },
    p => { p.manifest.blocks.pop(); },
    p => { p.manifest.blocks[1].refs = { upper: "R2" }; },
    p => { p.d.footprints[0].libraryId = "Unknown:Part"; },
    ...["segments","vias"].map(field => (p: ReturnType<typeof mixed>) => {
      const layout = decode(p.resources.get(front)!);
      layout[field][0].net = "draft:supply";
      p.resources.set(front, encode(layout));
    }),
  ] as ((p: ReturnType<typeof mixed>) => void)[]) {
    const p = mixed();
    change(p);
    await assert.rejects(p.build, change.toString());
  }
});

test("portable v2 recomputes the status, source membership, evidence and diagnostics", async () => {
  const original = await mixed().view();
  const changes: ((v: ViewV2) => void)[] = [
    v => { v.circuits.pop(); },
    v => { v.circuits[0]!.version = "2"; },
    v => { v.circuits[1]!.version = "1"; },
    v => { v.circuits[1]!.unresolved.push("middle"); },
    v => { v.circuits[1]!.unresolved.push("unknown"); },
    v => { v.circuits[1]!.unresolved = []; },
    v => { delete v.nets.find(n => n.id === key)!.status; },
    v => { v.nets.find(n => n.board)!.status = "unresolved"; },
    v => { v.diagnostics = v.diagnostics.filter(d => d.category !== "intent"); },
    v => { v.parts.find(p => p.id === "draft:upper")!.board = "front"; },
    v => { v.reverse.flatMap(r => r.pins).find(t => t.pin === pin)!.pads.push(v.boards[0]!.copper[0]!.id); },
  ];
  for (const change of changes) {
    const v = structuredClone(original);
    change(v);
    assert.throws(() => readView(v), change.toString());
  }
  assert.throws(() => readView({ ...original, version: 1 }));
});

function logicalProject() {
  const p = mixed();
  p.manifest.circuits.shift();
  p.manifest.blocks.shift();
  p.manifest.boards = [];
  return p;
}

test("a single logical resistor can have two independent boundaries and no physical scope", async () => {
  const p = logicalProject();
  p.d.components.length = 1;
  p.d.nets = ["a", "b"].map(pin => ({
    id: pin, name: pin.toUpperCase(), terminals: [{ component: "upper", pin }], status: "unresolved",
  }));
  p.d.constraints = [];
  const v = await p.view();
  assert.equal(v.parts.length, 1);
  assert.deepEqual(v.signals.map(s => s.id), ["signal:draft:a", "signal:draft:b"]);
  assert.deepEqual(v.diagnostics.filter(d => d.category === "intent").map(d => d.object),
    ["net:_:draft:a", "net:_:draft:b"]);
  assert.deepEqual([v.inventory, v.boards, v.ports, v.links], [[], [], [], []]);
  assert.equal(v.assembly, null);
  delete p.d.nets[0].status;
  await assert.rejects(p.build, e => e instanceof ProjectError && e.diagnostic.code === "circuit.shape" &&
    e.diagnostic.origin?.source === "circuit:logical" && e.diagnostic.origin.formatVersion === "2");
});

test("stripping all intent metadata cannot disguise an unresolved source as View 1", async () => {
  const p = logicalProject();
  // The same local ID in another occurrence cannot supply a missing peer.
  p.manifest.blocks.push({ id: "other", circuit: "logical" });
  const { circuits, ...legacy } = structuredClone(await p.view());
  assert.deepEqual(circuits[0]!.unresolved, ["supply"]);
  for (const net of legacy.nets) delete net.status;
  legacy.diagnostics = legacy.diagnostics.filter(d => d.category !== "intent");
  const downgraded = { ...legacy, version: 1 };
  assert.throws(() => readView(downgraded), /Invalid source terminal count/);
  assert.throws(() => readView(encode(downgraded)), /Invalid source terminal count/);
});

function relabel(v: ViewV2, source: string, name: string) {
  v.nets.find(n => n.sources[0] === source)!.name = name;
  v.signals.find(s => s.sources[0] === source)!.name = name;
}

test("the same logical net must have one name throughout repeated occurrences", async () => {
  const p = logicalProject();
  p.manifest.blocks.push({ id: "other", circuit: "logical" });
  const view = await p.view();
  for (const local of ["supply", "middle"]) {
    const forged = structuredClone(view);
    relabel(forged, "other:" + local, "DIFFERENT");
    assert.throws(() => readView(forged), /Inconsistent definition/);
  }
});

test("distinct logical nets cannot share a label within a definition", async () => {
  const p = logicalProject();
  p.manifest.blocks.push({ id: "other", circuit: "logical" });
  const forged = structuredClone(await p.view());
  for (const block of ["draft", "other"]) relabel(forged, block + ":supply", "GND");
  assert.throws(() => readView(forged), /Inconsistent definition/);
});

test("separate logical definitions may reuse labels and choose different names for the same local ID", async () => {
  const p = logicalProject();
  p.manifest.circuits.push({ id: "second", file: "circuits/second.json" });
  p.manifest.blocks.push({ id: "other", circuit: "second" });
  const second = structuredClone(p.d);
  second.project = "second";
  second.nets[0].name = "OTHER";
  p.resources.set("circuits/second.json", encode(second));
  const view = await p.view();
  assert.equal(view.nets.filter(n => n.name === "GND").length, 2);
  assert.deepEqual(view.nets.filter(n => n.status).map(n => n.name), ["IN", "OTHER"]);
});
