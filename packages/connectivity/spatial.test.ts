import test from "node:test";
import assert from "node:assert/strict";
import { nm, projectId, request } from "../contracts/index.ts";
import { importProject } from "../kicad/index.ts";
import { contact, disk, fill, rounded, type Shape } from "./geometry.ts";
import { inspectCopper } from "./index.ts";
import { spatialContact } from "./spatial.ts";

function ring(x: number, y: number, r: number, count: number) {
  return Array.from({ length:count }, (_,i)=>{
    const angle = 2*Math.PI*i/count;
    return { x:x+Math.round(r*Math.cos(angle)), y:y+Math.round(r*Math.sin(angle)) };
  });
}

// Two disjoint front fills with overlapping boxes. Only the back trace
// and via connect pads 1 and 2. Pad 3 belongs to the second fill.
async function control(count: number) {
  const pour = (at: number) => {
    const points = ring(at,at,10_000_000,count).map(({x,y})=>`(xy ${x/1e6} ${y/1e6})`);
    return `(filled_polygon (layer "F.Cu") (pts ${points.join(" ")}))`;
  };
  const text = `(kicad_pcb (version 20240108)
    (layers (0 "F.Cu" signal) (1 "In1.Cu" power) (2 "In2.Cu" signal) (31 "B.Cu" signal))
    (net 1 "CONTROL")
    (footprint "Lab:Control" (property "Reference" "J1") (layer "F.Cu") (at 0 0)
      (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (net 1))
      (pad "2" smd circle (at 16 16) (size 1 1) (layers "B.Cu") (net 1))
      (pad "3" smd circle (at 16 16) (size 1 1) (layers "F.Cu") (net 1)))
    (via (at 0 0) (size 1) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))
    (segment (start 0 0) (end 16 16) (width 0.2) (layer "B.Cu") (net 1))
    (arc (start -5 0) (mid 0 -5) (end 5 0) (width 0.2) (layer "In2.Cu") (net 1))
    (zone (net 1) (layer "F.Cu") ${pour(0)} ${pour(16_000_000)}))`;
  const result = await importProject(request(projectId("control"),1,1),"test",
    new Map([["test.kicad_pcb",new TextEncoder().encode(text)]]));
  assert.ok(result.ok,result.diagnostics[0]?.message);
  return result.snapshot.data.board!;
}

test("four-layer control exceeds the old edge product without joining separate islands",async ()=>{
  for (const size of [32,8192]) {
    let work = 0;
    const graph = inspectCopper(await control(size),[],undefined,{
      onProgress(p) { if (p.complete) work = p.work; },
    });
    assert.ok(work>0 && work<100_000);
    assert.equal(graph.limited.size,0);
    assert.ok(graph.warnings.some(w=>w.includes("freshness")));
    const net = graph.nets.get("CONTROL")!;
    assert.deepEqual(net.groups.map(g=>g.map(p=>p.pin)),[["1","2"],["3"]]);
    const [a,b,c] = net.pads;
    assert.deepEqual(net.path(a!.id,b!.id)!.items.map(o=>o.kind),["pad","via","track","pad"]);
    assert.equal(net.path(a!.id,c!.id),undefined);
    assert.equal(net.simulate([net.items.find(i=>i.kind==="via")!.id]).groups.length,3);
    assert.equal(net.islands.length,3);
    const fills = net.items.filter(i=>i.kind==="pour");
    assert.equal(fills[0]!.shape.edges.length*fills[1]!.shape.edges.length,size**2);
  }
});

test("indexed contacts agree with the exhaustive predicate including holes, bores and exact tangencies",async ()=>{
  const centre = {x:0,y:0};
  const outer = ring(0,0,1000,36), hole = ring(0,0,500,16);
  const annulus = fill([...outer,outer[0]!,...hole,hole[0]!,outer[0]!]);
  const samples: { shape: Shape; bore?: Shape }[] = [
    {shape:annulus},
    {shape:disk(centre,4000),bore:disk(centre,2000)},
    {shape:rounded(centre,4000,2000,45_000_000,2000),bore:rounded(centre,3000,1000,45_000_000,1000)},
    {shape:rounded(centre,40,4000,0,0)},
    {shape:fill(ring(0,0,1000,32))},
    {shape:inspectCopper(await control(16)).items.find(i=>i.kind==="arc")!.shape},
    {shape:fill(ring(0,-5_000_000,500_000,32))},
  ];
  for (const x of [-2001,-2000,-1000,0,499,500,999,1000,1001,2000,2001]) {
    samples.push({shape:fill(ring(x,0,1000,24))},{shape:disk({x,y:0},2)});
  }
  const indexed = spatialContact(()=>{});
  for (const [i,a] of samples.entries()) for (const [j,b] of samples.entries())
    assert.equal(indexed(a,b),contact(a,b),`sample ${i} against ${j}`);
  assert.equal(indexed({shape:annulus},{shape:disk(centre,20)}),false);
  for (const gap of [0,1]) assert.equal(indexed(
    {shape:fill(ring(0,0,1000,32))},{shape:fill(ring(2000+gap,0,1000,32))}),gap===0);
});

test("inspection stops on exhausted work or cancellation without a completed graph",async ()=>{
  const board = await control(4096);
  for (const maxWork of [0,NaN,Infinity,50_000_001])
    assert.throws(()=>inspectCopper(board,[],undefined,{maxWork}),/work limit/);
  let complete = false;
  assert.throws(()=>inspectCopper(board,[],undefined,{
    maxWork:5000, onProgress(p) { complete = p.complete; },
  }),/inspection incomplete.*5000/);
  assert.equal(complete,false);
  const controller = new AbortController();
  const signal = controller.signal;
  let last = 0;
  assert.throws(()=>inspectCopper(board,[],undefined,{
    signal, onProgress(p) {
      assert.ok(!p.complete && p.work>=last);
      last = p.work;
      if (last>=4096) controller.abort();
    },
  }),{name:"AbortError"});
  assert.ok(last>=4096);
  assert.throws(()=>inspectCopper(board,[],undefined,{signal}),{name:"AbortError"});
  assert.equal(inspectCopper(board).nets.get("CONTROL")!.groups.length,2);
});

test("the object sweep is bounded even when all pairs miss on the other axis",async ()=>{
  const board = await control(16);
  const track = board.traces[0]!;
  const traces = Array.from({length:2001},(_,i)=>({
    ...track, start:{...track.start,y:nm(i*1_000_000)}, end:{...track.end,y:nm(i*1_000_000)},
  }));
  assert.throws(()=>inspectCopper({...board,footprints:[],vias:[],zones:[],traces}),
    /Too many overlapping copper objects.*incomplete.*2000000/);
});
