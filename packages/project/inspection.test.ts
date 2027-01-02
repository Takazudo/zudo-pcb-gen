import assert from "node:assert/strict";
import test from "node:test";
import { projectId, request } from "../contracts/index.ts";
import { encode } from "./check.ts";
import { probePair } from "./inspection-example.ts";
import { inspectProject, resourceLimit } from "./inspection.ts";
import { checksum, readPortable } from "./portable.ts";

async function sample() {
  const {manifestBytes,resources} = await probePair();
  return inspectProject(manifestBytes,resources);
}

test("linked and board-only inspection retain scoped geometry, evidence and native contacts",async()=>{
  const view = await sample();
  assert.deepEqual(await readPortable(encode(view)),view);
  const [a,b] = view.boards;
  assert.ok(a && b);
  assert.equal(a.parts.length,2);
  assert.equal(a.footprints.length,3);
  assert.equal(a.footprints.flatMap(f=>f.pads).length,6);
  const [receiver,,hole] = a.footprints;
  assert.equal(receiver!.layer,"B.Cu");
  assert.equal(receiver!.angle,90000000);
  assert.deepEqual(receiver!.pads[0]!.at,[8000000,7000000]);
  assert.equal(hole!.pads[0]!.drill!.width,2000000);
  assert.equal(a.traces.length,2);
  assert.deepEqual(a.traces[1]!.mid,[17000000,6000000]);
  assert.equal(a.vias[0]!.diameter,1000000);
  assert.equal(a.zones[0]!.fills[0]!.points.length,4);
  assert.ok(a.warnings.includes("stored-fill-freshness-unknown"));
  assert.deepEqual(a.silk.map(s=>[s.layer,s.points.length]),[["B.SilkS",2],["B.SilkS",3]]);
  assert.equal(b.silk.length,0);
  assert.ok(b.warnings.includes("omitted.B.SilkS"));
  assert.equal(a.correspondence,"terminal-match");
  const shared = a.parts[0]!.pins[1]!;
  assert.equal(shared.occurrences.length,2);
  assert.deepEqual(shared.pads,receiver!.pads.slice(1).map(p=>p.id));
  assert.equal(b.correspondence,"board-only");
  assert.equal(b.parts.length,0);
  assert.notEqual(a.nets[0]!.id,b.nets[0]!.id);
  assert.equal(view.assembly?.instances[1]?.transform?.translation[2],9000000);

  const resource = encode({version:1,board:b});
  const manifest = encode({version:3,product:"pair",boards:[{id:b.id,stem:"approved",prepared:await checksum(resource)}]});
  const prepared = await inspectProject(manifest,new Map([["boards/output/approved.json",resource]]));
  assert.deepEqual(prepared.boards,[b]);
  assert.notEqual(view.revision.manifest,prepared.revision.manifest);
});

test("an internally rehashed view still has to prove scope, membership, measurements and rotation",async()=>{
  const original = await sample();
  for (const change of [
    (v:typeof original)=>{v.boards[0]!.parts[0]!.pins[1]!.pads.pop();},
    (v:typeof original)=>{v.boards[0]!.footprints[0]!.pads[1]!.net=v.boards[1]!.nets[0]!.id;},
    (v:typeof original)=>{v.boards[0]!.footprints[2]!.ref="U1";},
    (v:typeof original)=>{v.boards[0]!.vias[0]!.diameter=-1;},
    (v:typeof original)=>{v.origins.pop();},
    (v:typeof original)=>{Reflect.deleteProperty(v.assembly!.instances[0]!.transform!,"rotation");},
    (v:typeof original)=>{v.assembly!.instances[0]!.design="unknown";},
  ]) {
    const changed = structuredClone(original);
    change(changed);
    const {hash,...data} = changed;
    await assert.rejects(readPortable({...data,hash:await checksum(encode(data))}));
  }
  await assert.rejects(readPortable({...original,hash:"0".repeat(64)}),/Inconsistent/);
  await assert.rejects(readPortable({...original,version:4}));
});

test("source snapshots cannot mix revisions, reuse assignments or silently switch to board-only",async()=>{
  const {manifestBytes,resources} = await probePair();
  const text = (b:Uint8Array)=>new TextDecoder().decode(b);
  const m = JSON.parse(text(manifestBytes));
  const file = "boards/input/probe.kicad_pcb", pcb = resources.get(file)!;
  const pending = inspectProject(manifestBytes,resources);
  resources.delete(file);
  assert.equal((await pending).boards.length,2);
  await assert.rejects(inspectProject(manifestBytes,resources),/Missing/);
  const broken = Buffer.from(text(pcb).replace('(net "REF")','(net "DATA")'));
  resources.set(file,broken);
  await assert.rejects(inspectProject(manifestBytes,resources),/hash mismatch/);
  m.boards[0].pcb = await checksum(broken);
  await assert.rejects(inspectProject(encode(m),resources),/terminal mismatch/);
  const complex = Buffer.from(text(pcb).replace('(size 2 1)','(size 2 1) (padstack (mode custom))'));
  resources.set(file,complex);
  m.boards[0].pcb = await checksum(complex);
  const view = await inspectProject(encode(m),resources);
  assert.equal(view.boards[0]!.footprints[0]!.pads[0]!.shape,"unsupported");
  delete m.boards[0].netlist;
  await assert.rejects(inspectProject(encode(m),resources),/together/);
  await assert.rejects(inspectProject(manifestBytes,resources,request(projectId("other"),0,1)),/Wrong/);
  resources.set(file,new Uint8Array(resourceLimit+1));
  await assert.rejects(inspectProject(manifestBytes,resources),/Oversized/);
});

test("longest board scope, cancellation and restart from the same immutable inputs",async()=>{
  const {manifestBytes,resources} = await probePair();
  const long = "a".repeat(20);
  const source = encode(JSON.parse(new TextDecoder().decode(manifestBytes).replaceAll("input",long)));
  const renamed = new Map([...resources].map(([name,data])=>[name.replace("input",long),data]));
  const abort = new AbortController();
  const attempt = inspectProject(source,renamed,undefined,abort.signal);
  abort.abort();
  await assert.rejects(attempt,{name:"AbortError"});
  const view = await inspectProject(source,renamed);
  assert.equal(view.boards[0]!.parts.length,2);
});

test("a dashed silk line stays omitted even alongside supported artwork",async()=>{
  const {manifestBytes,resources} = await probePair();
  const m = JSON.parse(new TextDecoder().decode(manifestBytes));
  const name = "boards/input/probe.kicad_pcb";
  const data = Buffer.from(new TextDecoder().decode(resources.get(name)).replace("(type solid)) (layer \"B.SilkS\")","(type dash)) (layer \"B.SilkS\")"));
  resources.set(name,data);
  m.boards[0].pcb = await checksum(data);
  const [b] = (await inspectProject(encode(m),resources)).boards;
  assert.deepEqual(b!.silk.map(s=>s.points.length),[3]);
  assert.ok(b!.warnings.includes("omitted.B.SilkS"));
});

test("placed assembly limits include repeated artwork and holes on each plane",async()=>{
  const view = await sample();
  for (const silk of [true,false]) {
    const v = structuredClone(view), a = v.assembly!, b = v.boards[0]!;
    const row = a.instances[0]!;
    if (silk) b.silk[1]!.points = Array.from({length:5000},(_,i)=>[i,i%3]);
    else {
      const hole = b.footprints[2]!;
      hole.pads = Array.from({length:1100},(_,i)=>({...hole.pads[0]!,id:"input:hole:"+i}));
    }
    const read = async()=>{
      const {hash,...data} = v;
      return readPortable({...data,hash:await checksum(encode(data))});
    };
    await read();
    a.instances = Array.from({length:12},(_,i)=>({...row,id:"slot"+i}));
    await assert.rejects(read(),/Too much assembly geometry/);
  }
});
