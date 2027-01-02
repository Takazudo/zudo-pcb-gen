import assert from "node:assert/strict";
import test from "node:test";
import { validate } from "../board-generator/layout.ts";
import { encode } from "../project/check.ts";
import { divider } from "../project/examples.ts";
import { compileProject, readProject } from "../project/index.ts";
import { parseDraft, projectOccurrence, serializeDraft } from "./index.ts";

const blank = {
  version: "panel-draft/1", id: "cover", thickness: "1.600",
  outline: { start: ["-1","0"], end: ["25","18"] }, holes: [], graphics: [],
};
const round = { id: "bore", kind: "round", center: ["0","1"], diameter: "2" };
const slot = { id: "vent", kind: "slot", center: ["5","7"], size: ["4","1"], clockwise: 90 };
const points = [["3","4"],["8","5"],["5","9"]];
const art = { id: "logo", kind: "polygon", closed: true, filled: true, layer: "B.Cu", points };
const copy = { id: "loose", design: "cover" };
const transform = { origin: ["2","3","0"], translation: ["10","20","30"] };
const flat = { ...copy, id: "flat", transform };
const upright = { ...copy, id: "edge", transform: { ...transform, rotation: [[1,0,0],[0,0,-1],[0,1,0]] } };
const turned = { ...copy, id: "turned", transform: { ...transform, rotation: [[0,-1,0],[1,0,0],[0,0,1]] } };
const read = (change: object = {}) => parseDraft(JSON.stringify({ ...blank, ...change }));
const mm = (...xyz: number[]) => xyz.map(n => n * 1e6);

test("blank, holes-only and artwork-only panels require no electrical declarations", () => {
  const panel = read();
  assert.deepEqual(panel.outline, { start: mm(-1,0), end: mm(25,18) });
  assert.equal(panel.thickness, 1600000);
  assert.deepEqual(panel.occurrences, []);
  assert.throws(() => projectOccurrence(panel, "first"), /Unknown ID/);
  assert.deepEqual(read({ holes: [round] }).holes, [
    { id: "bore", kind: "round", center: mm(0,1), diameter: 2000000 },
  ]);
  const mask = read({ graphics: [{ ...art, layer: "F.Mask" }] });
  assert.equal(mask.holes.length, 0);
  assert.equal(mask.graphics[0]!.layer, "F.Mask");
});

test("six layers retain top-view XY, with artwork on the corresponding nominal surface", () => {
  const layers = ["F.Cu","B.Cu","F.Mask","B.Mask","F.SilkS","B.SilkS"];
  const graphics = layers.map((layer, i) => ({ ...art, id: "g"+i, layer }));
  const draft = read({ graphics, occurrences: [flat, upright] });
  for (const [i, g] of projectOccurrence(draft, "flat").graphics.entries()) {
    assert.equal(g.local.layer, layers[i]);
    assert(!("net" in g.local));
    const z = i%2 ? 30 : 31.6;
    assert.deepEqual(g.world, [mm(11,21,z),mm(16,22,z),mm(13,26,z)]);
  }
  const edge = projectOccurrence(draft, "edge");
  assert.deepEqual(edge.graphics[0]!.world![0], mm(11,18.4,31));
  assert.deepEqual(edge.graphics[1]!.world![0], mm(11,20,31));
});

test("reversible 30 × 128.5 mm panel turns both faces once and leaves the decorative ring undrilled", () => {
  const holes = [
    { ...slot, id: "north", center: ["6","5"], size: ["6","2"], clockwise: 0 },
    { ...slot, id: "south", center: ["21","122.5"], size: ["5","2"], clockwise: 90 },
  ];
  // Four filled trapezoids surround an empty diamond at (12,64).
  const graphics = [
    { ...art, id: "front", layer: "F.Cu", points: [["3","16"],["14","18"],["5","23"]] },
    { ...art, id: "rear", layer: "B.Cu", points: [["19","87"],["27","89"],["24","96"],["18","92"]] },
    { ...art, id: "ring-ne", layer: "F.SilkS", points: [["12","58"],["18","64"],["16","64"],["12","60"]] },
    { ...art, id: "ring-nw", layer: "F.SilkS", points: [["6","64"],["12","58"],["12","60"],["8","64"]] },
    { ...art, id: "ring-se", layer: "F.SilkS", points: [["18","64"],["12","70"],["12","68"],["16","64"]] },
    { ...art, id: "ring-sw", layer: "F.SilkS", points: [["12","70"],["6","64"],["8","64"],["12","68"]] },
  ];
  // Half turn about Y through the panel midplane. Both X and Z reverse.
  const pivot = ["15","0","0.8"];
  const occurrences = [
    { ...copy, id: "face-up", transform: { origin: pivot, translation: pivot } },
    { ...copy, id: "rear-up", transform: { origin: pivot, translation: pivot, rotation: [[-1,0,0],[0,1,0],[0,0,-1]] } },
  ];
  const outline = { start: ["0","0"], end: ["30","128.5"] };
  const draft = read({ outline, holes, graphics, occurrences });
  const json = serializeDraft(draft);
  const restored = parseDraft(json);
  assert.equal(serializeDraft(restored), json);
  assert.equal(serializeDraft(read({ outline, holes: holes.toReversed(), graphics: graphics.toReversed(),
    occurrences: occurrences.toReversed() })), json);
  assert.deepEqual(restored.outline, { start: mm(0,0), end: mm(30,128.5) });
  assert.deepEqual(restored.holes.map(h => [h.id,h.kind,h.center]), [
    ["north","slot",mm(6,5)], ["south","slot",mm(21,122.5)],
  ]);
  assert(!("parts" in restored || "nets" in restored));
  const up = projectOccurrence(draft, "face-up"), rear = projectOccurrence(restored, "rear-up");
  assert.deepEqual([up.id, rear.id], ["face-up","rear-up"]);
  for (const panel of [up, rear]) {
    const flipped = panel === rear;
    const prefix = "panel:cover:" + panel.id;
    assert.deepEqual(panel.holes.map(h => h.key), [prefix+":hole:north", prefix+":hole:south"]);
    assert.deepEqual(panel.graphics.map(g => g.key), graphics.map(g => prefix+":graphic:"+g.id));
    const ringX = flipped ? 18 : 12;
    assert(!panel.holes.some(({ world }) => world!.center[0] === ringX*1e6 && world!.center[1] === 64e6));
    for (const [i, { id, layer, points }] of graphics.entries()) {
      const { local, world } = panel.graphics[i]!;
      assert.equal(local.id, id);
      assert.equal(local.layer, layer);
      assert(!("net" in local));
      assert.deepEqual(local.points, points.map(([x,y]) => mm(Number(x),Number(y))));
      const z = layer === "B.Cu" ? 0 : 1.6;
      assert.deepEqual(world, points.map(([x,y]) =>
        mm(flipped ? 30-Number(x) : Number(x), Number(y), flipped ? 1.6-z : z)));
    }
  }
  assert.deepEqual(up.holes.map(h => h.world!.majorAxis), [[1,0,0],[0,1,0]]);
  assert.deepEqual(rear.holes.map(h => h.world), [
    { center: mm(24,5,1.6), frontCenter: mm(24,5,0), majorAxis: [-1,0,0] },
    { center: mm(9,122.5,1.6), frontCenter: mm(9,122.5,0), majorAxis: [0,1,0] },
  ]);
});

test("repeated locations share local geometry and preserve distinct stable selection keys", () => {
  const draft = read({ holes: [slot,round], graphics: [art], occurrences: [copy, flat, upright, turned] });
  const a = projectOccurrence(draft, "turned"), b = projectOccurrence(draft, "edge");
  assert.deepEqual(a.outline!.back[0], mm(13,17,30));
  assert.deepEqual(a.outline!.front[2], mm(-5,43,31.6));
  assert.deepEqual(a.holes[0]!.world, { center: mm(12,18,30), frontCenter: mm(12,18,31.6), majorAxis: null });
  assert.deepEqual(a.holes[1]!.world, { center: mm(6,23,30), frontCenter: mm(6,23,31.6), majorAxis: [-1,0,0] });
  assert.deepEqual(b.holes[1]!.world, { center: mm(13,20,34), frontCenter: mm(13,18.4,34), majorAxis: [0,0,1] });
  assert.deepEqual(a.graphics[0]!.world, [mm(9,21,30),mm(8,26,30),mm(4,23,30)]);
  assert.equal(a.holes[1]!.local, b.holes[1]!.local);
  assert.equal(a.holes[1]!.key, "panel:cover:turned:hole:vent");
  assert.notEqual(a.holes[1]!.key, b.holes[1]!.key);
  assert.notEqual(a.graphics[0]!.key, b.graphics[0]!.key);
  const loose = projectOccurrence(draft, "loose");
  assert.equal(loose.outline, null);
  assert.equal(loose.holes[1]!.world, null);
  assert.equal(loose.graphics[0]!.world, null);
  assert.equal(loose.graphics[0]!.local, draft.graphics[0]);
  assert.equal(loose.graphics[0]!.key, "panel:cover:loose:graphic:logo");
});

test("slot major axis starts along the longer size then turns clockwise", () => {
  const axes = [[1,0,0],[0,1,0],[-1,0,0],[0,-1,0]];
  for (const [i, clockwise] of [0,90,180,270].entries()) {
    for (const [offset, size] of [["4","1"],["1","4"]].entries()) {
      const draft = read({ holes: [{ ...slot, clockwise, size }], occurrences: [flat] });
      const h = projectOccurrence(draft, "flat").holes[0]!;
      assert(h.local.kind === "slot");
      assert.equal(h.local.angle, clockwise * 1e6);
      assert.deepEqual(h.world!.majorAxis, axes[(i+offset)%4]);
    }
  }
});

test("canonical JSON round trips without mutable inputs, indices or derived data", () => {
  const holes = [slot, round], graphics = [art, { ...art, id: "badge" }], occurrences = [flat, copy];
  const bytes = encode({ ...blank, holes, graphics, occurrences });
  const draft = parseDraft(bytes);
  bytes.fill(0);
  const json = serializeDraft(draft);
  assert.equal(json, serializeDraft(read({ holes: holes.reverse(), graphics: graphics.reverse(),
    occurrences: occurrences.reverse(), thickness: "1.6" })));
  assert.deepEqual(parseDraft(json), draft);
  assert.equal(serializeDraft(parseDraft(json)), json);
  assert.doesNotMatch(json, /world|majorAxis|panel:|1\.600/);
  assert.deepEqual(JSON.parse(json).occurrences[1], copy);
  function frozen(v: unknown) {
    if (v && typeof v === "object") {
      assert(Object.isFrozen(v));
      Object.values(v).forEach(frozen);
    }
  }
  frozen(draft);
  frozen(projectOccurrence(draft, "flat"));
  assert.throws(() => Object.assign(draft.graphics[0]!.points[0]!, { 0: 0 }), TypeError);
});

test("exact predicates preserve winding, a single optional closure and tiny nonzero areas", () => {
  const concave = [["0","0"],["5","0"],["10","0"],["6","4"],["10","10"],["0","10"]];
  for (const ring of [concave, concave.toReversed()]) {
    const closed = read({ graphics: [{ ...art, points: [...ring, ring[0]] }] });
    assert.deepEqual(closed, read({ graphics: [{ ...art, points: ring }] }));
    assert.deepEqual(JSON.parse(serializeDraft(closed)).graphics[0].points, ring);
  }
  // Consecutive integer vectors with determinant -1 nm² despite large products.
  const far = "9007199254.740991", near = "9007199254.74099", less = "9007199254.740989";
  const draft = read({ outline: { start: ["0","0"], end: [far,far] },
    graphics: [{ ...art, points: [["0","0"],[far,near],[near,less]] }] });
  assert.equal(draft.graphics[0]!.points[1]![0], Number.MAX_SAFE_INTEGER);
  assert.deepEqual(parseDraft(serializeDraft(draft)), draft);
});

test("containment uses rotated full extents, including half-nm boundary cases", () => {
  read({ holes: [{ ...slot, center: ["-0.5","2"] }] });
  for (const h of [
    { ...slot, center: ["-0.5","2"], clockwise: 0 }, { ...slot, center: ["8","1.999999"] },
    { ...round, diameter: "2.000001" }, { ...round, center: ["24.000001","17"] },
    { ...round, center: ["3","17.000001"] },
  ]) assert.throws(() => read({ holes: [h] }), /outside outline/);
});

test("strict JSON, version, fields, IDs, decimal precision and dimensions", () => {
  const json = JSON.stringify(blank);
  assert.throws(() => parseDraft("{"));
  assert.throws(() => parseDraft(Uint8Array.of(0xff)));
  assert.throws(() => parseDraft(json.replace('"id"', '"\\u0069d":"other","id"')), /Duplicate JSON key/);
  assert.throws(() => parseDraft(json.replace('"start"', '"start":null,"start"')), /Duplicate JSON key/);
  assert.throws(() => parseDraft("[".repeat(25) + "]".repeat(25)), /depth/);
  const withSlot = JSON.stringify({ ...blank, holes: [slot] });
  for (const n of ["90.0000000000000001","9e1","9007199254740992"])
    assert.throws(() => parseDraft(withSlot.replace(":90", ":"+n)), /safe integer/);
  for (const change of [
    { version: 1 }, { version: "panel-draft/2" }, { id: "a:b" }, { id: "a".repeat(21) },
    { parts: [] }, { graphics: undefined }, { holes: null }, { occurrences: {} },
    { outline: { ...blank.outline, radius: "1" } }, { outline: { ...blank.outline, end: ["-1","1"] } },
    { outline: { ...blank.outline, start: ["0","20"] } }, { outline: { ...blank.outline, start: [0,0] } },
    { holes: [round,round] }, { graphics: [art,art] }, { holes: [round], graphics: [{ ...art, id: round.id }] },
    { occurrences: [copy,copy] }, { occurrences: [{ ...copy, design: "unknown" }] },
  ]) assert.throws(() => read(change));
  for (const thickness of [0,1,"0","-1","0.0000001","1e-6"," 1","01","9007199254.740992"])
    assert.throws(() => read({ thickness }));
  for (const change of [
    { id: "A" }, { id: "a".repeat(33) }, { kind: "via" }, { plated: true }, { diameter: "-1" },
    { diameter: "0" }, { diameter: "2.0000001" }, { center: ["1"] }, { clockwise: 0 }, { net: "power" },
  ]) assert.throws(() => read({ holes: [{ ...round, ...change }] }));
  for (const change of [
    { size: ["1","1.0"] }, { size: ["0","2"] }, { size: ["3","-1"] }, { size: ["1","2","3"] },
    { diameter: "1" }, { clockwise: 45 }, { clockwise: 360 }, { clockwise: "90" }, { clockwise: undefined },
  ]) assert.throws(() => read({ holes: [{ ...slot, ...change }] }));
});

test("closed filled polygons reject unsupported fields, degenerate, touching and crossing edges", () => {
  for (const change of [
    { layer: "Edge.Cuts" }, { layer: "F.Silk" }, { kind: "arc" }, { curves: [] }, { net: null },
    { net: "signal" }, { assigned: false }, { closed: false }, { closed: undefined }, { filled: false },
    { points: [["3","4"],["8","5"],["5","9","2"]] }, { points: [...points,["26","1"]] },
    { points: [...points,["1","0.0000001"]] }, { points: points.slice(0,2) },
    { points: [...points,points[0],points[0]] }, { points: [...points,points[1]] },
    { points: [points[0],points[1],points[1],points[2]] }, { points: [points[0],points[1],points[0]] },
  ]) assert.throws(() => read({ graphics: [{ ...art, ...change }] }));
  for (const ring of [
    [[0,0],[2,2],[3,3]], // collinear
    [[0,0],[5,0],[3,0],[4,4],[0,4]], // reversal
    [[0,0],[5,5],[0,5],[5,0]], // zero signed area
    [[0,0],[6,6],[0,5],[5,0]], // unequal lobes
    [[0,0],[6,0],[6,6],[3,0],[0,6]], // endpoint on an unrelated edge
    [[0,0],[6,0],[6,6],[4,0],[2,0],[0,6]], // collinear overlap
    [[0,0],[0,4],[5,0],[6,6]], // closing edge crosses an earlier edge
  ]) {
    const polygon = { ...art, points: ring.map(p => p.map(String)) };
    assert.throws(() => read({ graphics: [polygon] }), /edges|area/);
  }
});

test("reject malformed or improper transforms and overflow even without features", () => {
  for (const change of [
    { scale: 2 }, { translation: ["1","2"] }, { origin: undefined }, { origin: ["0","0","0.0000001"] },
    { rotation: [[-1,0,0],[0,1,0],[0,0,1]] }, { rotation: [[1,0,0],[1,0,0],[0,0,1]] },
    { rotation: [[1,1,0],[0,1,0],[0,0,1]] }, { rotation: [[2,0,0],[0,1,0],[0,0,1]] },
    { translation: ["9007199254.740991","0","0"] }, { translation: ["0","0","9007199254.740991"] },
  ]) assert.throws(() => read({ occurrences: [{ ...copy, transform: { ...transform, ...change } }] }));
  assert.throws(() => read({ occurrences: [{ ...copy, transform: null }] }));
  const far = ["-9007199254.740991","0","0"];
  const draft = read({ occurrences: [{ ...copy, transform: { origin: far, translation: far } }] });
  assert.deepEqual(projectOccurrence(draft, copy.id).outline!.front[2], mm(25,18,1.6));
});

test("256 KiB counts UTF-8 bytes before parsing", () => {
  const text = JSON.stringify(blank).padEnd(256*1024);
  const bytes = new TextEncoder().encode(text);
  assert.deepEqual(parseDraft(text), parseDraft(bytes));
  assert.throws(() => parseDraft(text+" "), /256 KiB/);
  assert.throws(() => parseDraft(new Uint8Array(bytes.length+1)), /256 KiB/);
  assert.throws(() => parseDraft(text.slice(0,-1)+"é"), /256 KiB/);
});

test("64 holes, graphics and occurrences per collection, plus one-over failures", () => {
  function rows<T extends { id: string }>(base: T, n: number) {
    return Array.from({ length: n }, (_, i) => ({ ...base, id: base.id+i }));
  }
  const draft = read({ holes: rows(round,64), graphics: rows(art,64), occurrences: rows(flat,64) });
  assert.equal(draft.occurrences.length, 64);
  assert.equal(projectOccurrence(draft,"flat63").holes.length, 64);
  assert.equal(draft.graphics.length, 64);
  for (const excess of [{ holes: rows(round,65) },{ graphics: rows(art,65) },{ occurrences: rows(copy,65) }])
    assert.throws(() => read(excess), /collection size/);
});

test("64 distinct points plus closure and 512 total, with one-over and early rejection", () => {
  // Split the top edge of a rectangle into short, non-reversing segments.
  const ring = (n: number) => [
    ...Array.from({ length: n-2 }, (_, i) => [(i/10).toFixed(1),"0"]), ["10","1"],["0","1"],
  ];
  function graphic(n: number, i: number) {
    return { ...art, id: "g"+i, points: [...ring(n),["0.0","0"]] };
  }
  const full = Array.from({ length: 8 }, (_, i) => graphic(64,i));
  const draft = read({ graphics: full });
  assert.equal(draft.graphics.flatMap(g => g.points).length, 512);
  assert.throws(() => read({ graphics: [{ ...art, points: ring(65) }] }), /64 polygon/);
  assert.throws(() => read({ graphics: [graphic(65,0)] }), /collection size/);
  const excess = [...full.slice(0,7),graphic(62,7),graphic(3,8)];
  assert.throws(() => read({ graphics: excess }), /512/);
  excess[8]!.points = [["0","0"],["1","1"],["2","2"],["0","0"]];
  assert.throws(() => read({ graphics: excess }), /512/);
});

test("electrical project and layout entry points still reject partless boards and artwork", async () => {
  const { manifestBytes, resources } = divider();
  const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
  const manifest = decode(manifestBytes);
  const file = "boards/front/board.json";
  const layout = decode(resources.get(file)!);
  const circuit = (await readProject(manifestBytes, resources)).circuits[0]!.data;
  assert(circuit.version === "1");
  for (const missing of [{ circuits: [] }, { blocks: [] }]) {
    await assert.rejects(readProject(encode({ ...manifest, ...missing }), resources), /collection size/);
  }
  for (const extra of [{ holes: [round] }, { graphics: [art] }]) {
    resources.set(file, encode({ ...layout, ...extra }));
    await assert.rejects(compileProject(await readProject(manifestBytes, resources)), /Expected fields version outline/);
  }
  resources.set(file, encode({ ...layout, placements: [], segments: [], vias: [] }));
  delete manifest.blocks[0].board;
  await assert.rejects(compileProject(await readProject(encode(manifest), resources)), /assigned components/);
  for (const change of [{ layer: "F.Mask" },{ layer: "F.SilkS" },{ end: ["110","72"] },{ net: "absent" }]) {
    const segments = [{ ...layout.segments[0], ...change }];
    const reason = "layer" in change ? /segments\[0\]\.layer.*feed.*F\.Cu or B\.Cu/ :
      "net" in change ? /segments\[0\]\.net.*Unknown net.*feed/ : /segments\[0\].*feed.*orthogonal segment/;
    assert.throws(() => validate({ ...layout, segments }, circuit), reason);
  }
  delete layout.segments[0].net;
  assert.throws(() => validate(layout, circuit), /Expected exactly/);
});
