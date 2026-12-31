import { test } from "node:test";
import assert from "node:assert/strict";
import { projectId, request } from "../contracts/index.ts";
import { importProject } from "../kicad/index.ts";
import { cornerExample } from "./corner-example.ts";
import { inspectCopper } from "./index.ts";

async function sample(body: string) {
  const text = `(kicad_pcb (version 20240108)
    (layers (0 "F.Cu" signal) (1 "In1.Cu" power) (2 "In2.Cu" signal) (31 "B.Cu" signal))
    (net 1 "BUS") (net 2 "OTHER") ${body})`;
  return project(text);
}
async function project(text:string) {
  const result = await importProject(request(projectId("test"), 1, 1), "sample",
    new Map([["sample.kicad_pcb", new TextEncoder().encode(text)]]));
  assert.ok(result.ok, result.diagnostics[0]?.message);
  return {board:result.snapshot.data.board!, diagnostics:result.diagnostics,
    document: result.snapshot.data.documents.get("sample.kicad_pcb")!};
}
async function read(body:string) {
  return (await sample(body)).board;
}
const fp = (pads: string) => `(footprint "Lab:Contact" (property "Reference" "J7")
  (property "Value" "Clock") (layer "F.Cu") (at 0 0) ${pads})`;
const pad = (x: number, layer = "F.Cu", pin = 1, y = 0) =>
  `(pad "${pin}" smd circle (at ${x} ${y}) (size 1 1) (layers "${layer}") (net 1))`;
const via = '(via (at 4 0) (size 1) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))';
const line = (start: string, end: string, layer = "F.Cu", net = 1) =>
  `(segment (start ${start}) (end ${end}) (width 0.2) (layer "${layer}") (net ${net}))`;

test("cuts change the physical graph without merging repeated pins or changing assignments", async () => {
  const board = await read(fp(pad(0) + pad(7, "B.Cu")) + via + line("0 0","4 0") + line("4 0","7 0","B.Cu"));
  const before = structuredClone(board);
  const graph = inspectCopper(board);
  const bus = graph.nets.get("BUS")!;
  const [a,b] = bus.pads;
  const cut = bus.items.find(i => i.kind === "via")!.id;
  assert.notEqual(a!.id,b!.id);
  assert.equal(bus.terminals.size,1);
  assert.equal(graph.search("j7.1")[0],bus);
  assert.equal(graph.search("clock")[0],bus);
  const path = bus.path(a!.id,b!.id)!;
  assert.deepEqual(path.items.map(i=>i.kind), ["pad","track","via","track","pad"]);
  assert.equal(path.trackMm,7);
  const broken = bus.simulate([cut]);
  assert.equal(broken.groups.length,2);
  assert.equal(broken.path(a!.id,b!.id),undefined);
  assert.deepEqual(broken.terminals,bus.terminals);
  assert.deepEqual(broken.simulate([]).path(a!.id,b!.id),path);
  assert.equal(bus.groups.length,1);
  assert.deepEqual(board,before);
});

test("blind spans use stack order and leave coincident unplated layers separate", async () => {
  const board = await read(fp(pad(4) + pad(4,"In1.Cu",2) + pad(4,"B.Cu",3)) +
    via.replace("(via ", "(via blind ").replace("B.Cu","In2.Cu"));
  const bus = inspectCopper(board).nets.get("BUS")!;
  assert.deepEqual(bus.groups.map(g=>g.map(p=>p.pin)),[["1","2"],["3"]]);
});

test("a plated slot joins layers but its bore, NPTH and mask openings do not", async () => {
  const slot = '(pad "4" thru_hole oval (at 4 0 90) (size 2 4) (drill oval 1 3) (layers "*.Cu") (net 1))';
  const board = await read(fp(slot + pad(2,"B.Cu") + pad(6) +
    pad(1,"F.Mask") + slot.replace("thru_hole","np_thru_hole")) + line("3.5 0","4.5 0"));
  const bus = inspectCopper(board).nets.get("BUS")!;
  assert.equal(bus.pads.length,3);
  assert.equal(bus.groups.length,1);
  assert.deepEqual(bus.islands.map(g=>g.length).sort(),[1,3]);
});

test("same-layer side contact at exactly one radius counts, a 1 nm gap does not", async () => {
  for (const gap of [0,1]) {
    const board = await read(fp(pad(0)+pad(5)) + line("0 0","4 0") +
      line(`3 ${gap ? "0.200001" : "0.2"}`, "5 0.2") + line("0 0","5 0","F.Cu",2));
    assert.equal(inspectCopper(board).nets.get("BUS")!.groups.length, gap ? 2 : 1);
  }
});

const ring = (points: number[][], layer = "F.Cu") =>
  `(filled_polygon (layer "${layer}") (pts ${points.map(([x,y])=>`(xy ${x} ${y})`).join(" ")}))`;
const zone = (fills: string) => `(zone (net 1) (layers "F.Cu" "B.Cu") ${fills})`;

test("stored fills bridge through a via, separate islands and voids stay isolated", async () => {
  const front = ring([[-2,-2],[8,-2],[8,2],[2,2],[2,1],[3,1],[3,-1],[1,-1],[1,1],[2,1],[2,2],[-2,2]]);
  const back = ring([[3,-2],[9,-2],[9,2],[3,2]],"B.Cu");
  const island = ring([[11,-2],[13,-2],[13,2],[11,2]]);
  const board = await read(fp(pad(0)+pad(2)+pad(7,"B.Cu")+pad(12)) + via + zone(front+back+island));
  const bus = inspectCopper(board).nets.get("BUS")!;
  const [a,hole,b,other] = bus.pads;
  assert.equal(bus.groups.length,3);
  assert.deepEqual(bus.path(a!.id,b!.id)!.items.map(x=>x.kind),["pad","pour","via","pour","pad"]);
  assert.equal(bus.path(a!.id,hole!.id),undefined);
  assert.equal(bus.path(a!.id,other!.id),undefined);
  assert.equal(bus.path(a!.id,b!.id)!.trackMm,0);
});

test("keepouts, zone outlines, complex pads and pads with no net cannot bridge a gap", async () => {
  const shape = ring([[-2,-2],[8,-2],[8,2],[-2,2]]);
  const board = await read(fp(pad(0)+pad(2)+pad(1).replace("circle","custom") +
    pad(1).replace("(net 1)","")) + zone("(keepout)"+shape) + zone(shape.replace("filled_polygon","polygon")));
  const graph = inspectCopper(board);
  assert.equal(graph.nets.get("BUS")!.groups.length,2);
  assert.ok(graph.limited.has("BUS"));
  assert.equal(graph.nets.has(""),false);
});

test("arcs take the sweep through mid, never connect along the chord", async () => {
  const board = await read(fp(pad(-5)+pad(5)+pad(0)+pad(0,"F.Cu",2,-5)) +
    '(arc (start -5 0) (mid 0 -5) (end 5 0) (width 0.2) (layer "F.Cu") (net 1))');
  const bus = inspectCopper(board).nets.get("BUS")!;
  const [a,b,c,d] = bus.pads;
  assert.equal(bus.groups.length,2);
  assert.equal(bus.path(a!.id,c!.id),undefined);
  assert.ok(bus.path(b!.id,d!.id));
  assert.ok(Math.abs(bus.path(a!.id,b!.id)!.trackMm-5*Math.PI)<1e-9);
});

test("rounded corners and rotated pad extents do not use bounding boxes", async () => {
  const {board,diagnostics,document} = await sample(fp('(pad "1" smd roundrect (at 0 0) (size 4 4) (roundrect_rratio 0.25) (layers "F.Cu") (net 1))' +
    '(pad "2" smd rect (at 5 0 90) (size 1 6) (layers "F.Cu") (net 1))' +
    pad(2.2,"F.Cu",3,2.2) + pad(5,"F.Cu",4,2)));
  assert.deepEqual(inspectCopper(board,diagnostics,document).nets.get("BUS")!.groups.map(g=>g.length),[2,1,1]);
});

test("offset rotates the copper flash about the drill anchor, as in native plots", async () => {
  const board = await read(fp('(pad "1" thru_hole rect (at 10 10 90) (size 5 2) (drill 0.6 (offset 1 0)) (layers "*.Cu") (net 1))'
    +pad(10,"B.Cu",2,6)+pad(10,"F.Cu",3,12.5)));
  const bus = inspectCopper(board).nets.get("BUS")!;
  const shifted = bus.pads[0]!;
  assert.equal((shifted.shape.top+shifted.shape.bottom)/4e6,9);
  assert.equal((shifted.bore!.top+shifted.bore!.bottom)/4e6,10);
  assert.deepEqual(bus.groups.map(g=>g.length),[2,1]);
});

test("a stable UUID identifies one occurrence independent of enumeration", async () => {
  const id = "1429479a-11b2-4cd6-9ec7-bf2fb1968b15";
  const first = pad(0).replace("(at",`(uuid "${id}") (at`);
  for (const pads of [first+pad(1),pad(1)+first]) {
    const graph = inspectCopper(await read(fp(pads)));
    const bus = graph.nets.get("BUS")!;
    assert.equal(bus.pads.find(p=>p.source)?.id,"pad:board:"+id);
    assert.throws(()=>bus.simulate([bus.pads[0]!.id]),/Cut/);
  }
});

test("a chamfer cannot inherit the contact at a removed corner of a roundrect", async () => {
  const plain = await project(cornerExample(false));
  const cut = await project(cornerExample(true));
  const graph = inspectCopper(plain.board,plain.diagnostics,plain.document);
  assert.equal(graph.limited.size,0);
  assert.equal(graph.nets.get("CHECK")!.groups[0]!.length,2);
  for (const source of [cut.document,plain.document,undefined]) {
    const uncertain = inspectCopper(cut.board,cut.diagnostics,source);
    assert.ok(uncertain.limited.has("CHECK"),"Missing or unsupported corner evidence must mark this net incomplete");
    assert.equal(uncertain.nets.get("CHECK")!.pads.length,1);
    assert.ok(uncertain.warnings.some(w=>w.includes("corner")));
  }
});

test("a net stays discoverable when corner checks exclude all of its assigned copper", async () => {
  const {board,diagnostics,document} = await sample(fp(
    '(pad "1" smd roundrect (at 1 1) (size 4 4) (layers "F.Cu") (roundrect_rratio 0.05) '+
    '(chamfer_ratio 0.45) (chamfer top_left) (net 1))'));
  const graph = inspectCopper(board,diagnostics,document);
  assert.ok(graph.limited.has("BUS"));
  assert.equal(graph.items.length,0);
  assert.equal(graph.search("bus")[0]?.name,"BUS");
});

const artwork = (layer:string,assignment="") =>
  `(gr_poly (pts (xy 0 -1) (xy 7 -1) (xy 7 1) (xy 0 1)) (stroke (width 0) (type solid))
    (fill solid) (layer "${layer}") ${assignment})`;

test("a polygon bridge limits only its assigned net without adding a contact or hiding supported paths",async()=>{
  const pair = fp(pad(0)+pad(7,"F.Cu",2));
  const other = fp((pad(0,"B.Cu")+pad(7,"B.Cu",2)).replaceAll("net 1","net 2"))+line("0 0","7 0","B.Cu",2);
  const bare = inspectCopper(await read(pair+other));
  assert.equal(bare.nets.get("BUS")!.groups.length,2);
  assert.equal(bare.limited.size,0);
  assert.deepEqual(bare.warnings,[]);
  for (const layer of ["F.Cu","B.Cu","In2.Cu"]) {
    const graph = inspectCopper(await read(pair+other+artwork(layer,"(net 1)").repeat(2)));
    assert.deepEqual(graph.limited,new Set(["BUS"]));
    assert.deepEqual(graph.warnings,["Assigned copper polygons omitted"]);
    assert.deepEqual(graph.items,bare.items);
    assert.equal(graph.nets.get("OTHER")!.groups.length,1);
    const bus = graph.search("BUS")[0]!;
    assert.equal(bus.groups.length,2);
    assert.equal(bus.path(bus.pads[0]!.id,bus.pads[1]!.id),undefined);
  }
  const stored = zone(ring([[-1,-1],[8,-1],[8,1],[-1,1]]));
  const mixed = inspectCopper(await read(pair+stored+artwork("F.Cu","(net 1)")));
  assert.equal(mixed.nets.get("BUS")!.groups.length,1);
  assert.ok(mixed.limited.has("BUS"));
  assert.ok(mixed.warnings.some(w=>w.includes("freshness unknown")));
});

test("graphic-only copper is disclosed with or without a net and non-copper graphics leave the graph alone",async()=>{
  const empty = inspectCopper(await read(artwork("B.Cu")+artwork("F.Cu","(net 0)")));
  assert.equal(empty.items.length,0);
  assert.equal(empty.nets.size,0);
  assert.equal(empty.limited.size,0);
  assert.deepEqual(empty.warnings,["Unassigned copper polygons omitted"]);
  const assigned = inspectCopper(await read(artwork("In1.Cu","(net 1)")));
  assert.ok(assigned.limited.has("BUS"));
  assert.deepEqual(assigned.search("bus")[0]!.items,[]);
  for (const layer of ["F.Mask","B.Mask","F.SilkS","B.SilkS","Edge.Cuts"]) {
    const graph = inspectCopper(await read(artwork(layer)));
    assert.equal(graph.omittedCopper,false);
    assert.deepEqual(graph.warnings,[]);
  }
});
