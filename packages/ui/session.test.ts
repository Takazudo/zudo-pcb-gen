import test from "node:test";
import assert from "node:assert/strict";
import { browserProject, parseDrawing, Session, type Drawing } from "./project.ts";
import { objectId, projectId, type Result } from "../contracts/index.ts";
import { example } from "../../apps/viewer/src/demo.ts";

test("reject ambiguous or unusable projections", () => {
  const data = JSON.parse(example);
  for (const bad of [{version:2}, {nets:[data.nets[0],data.nets[0]]},
    {nets:[{...data.nets[0],pins:[{x:-1,y:1,label:"X"},data.nets[0].pins[0]]}]}])
    assert.throws(() => parseDrawing(JSON.stringify({...data,...bad})));
});

test("watch, stale recovery, removal, ignored late success and rejection, same-project reopen",async () => {
  let input = example;
  const reader = browserProject(projectId("sample"),async () => new TextEncoder().encode(input).buffer);
  const session = new Session();
  let update = () => {};
  let stops = 0;
  const deferred = pending<Result<Drawing>>();
  const late = pending<Result<Drawing>>();
  const project = { ...reader,
    watch(fn: () => void) { update = fn; return () => { stops++; }; },
    read: (ticket: Parameters<typeof reader.read>[0], signal: AbortSignal) =>
      ticket.sequence === 2 ? deferred.promise : ticket.sequence === 3 ? late.promise : reader.read(ticket, signal),
  };
  const first = session.open(project);
  assert.equal(session.status,"Loading…");
  await first;
  const original = session.snapshot!;
  session.selected = objectId("pulse");
  const slow = session.refresh();
  const fail = session.refresh();
  input = "{";
  const stale = pending<void>();
  session.changed = () => { if (session.status.startsWith("Stale")) stale.resolve(); };
  update();
  await stale.promise;
  assert.match(String(session.status), /Stale/);
  assert.equal(session.snapshot,original);
  input = example;
  await session.refresh();
  assert.equal(session.selected,"pulse");
  input = JSON.stringify({version:1,title:"Empty",nets:[]});
  await session.refresh();
  assert.equal(session.selected,undefined);
  assert.equal(String(session.status),"Selection removed");
  deferred.resolve({ok:true,snapshot:{...original,revision:{...original.revision,sequence:2}},diagnostics:[]});
  await slow;
  assert.equal(session.snapshot!.data.title,"Empty");
  await session.open(reader);
  late.reject(Error("late"));
  await fail;
  assert.equal(stops,1);
  assert.equal(String(session.status),"Current");
});

function pending<T>() {
  let resolve!: (value:T) => void;
  let reject!: (reason:unknown) => void;
  const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no; });
  return {promise,resolve,reject};
}

test("a matching schematic and board require their own same-revision netlist",async () => {
  const {circuitProject}=await import("../../apps/viewer/src/features/schematic/project.ts");
  const session=new Session();
  const file=(name:string)=>new File([],name);
  const board=file("control.rev2.kicad_pcb"), sheet=file("control.rev2.kicad_sch");
  const other=file("control.net");
  for (const files of [[board,sheet],[sheet,board],[other,sheet,board]]) {
    await session.open(circuitProject(files));
    assert.equal(session.snapshot,undefined);
    assert.equal(session.diagnostics[0]?.code,"viewer.circuit");
    assert.match(session.status,/^Invalid · Missing control\.rev2\.net\..*KiCad vE S-expression.*same revision/);
  }
  for (const files of [[board,file("other.kicad_sch")],[sheet,board,sheet],
    [sheet,board,file("control.rev2.json")],[board,sheet,other,file("extra.net")]]) {
    await session.open(circuitProject(files));
    assert.equal(session.snapshot,undefined);
    assert.match(session.status,/^Invalid · Choose matching/);
  }
});

test("only an accepted structured revision exposes its exact board and mapping",async () => {
  const {compile}=await import("../schematic-layout/examples.ts");
  const {bindingFor,circuitProject}=await import("../../apps/viewer/src/features/schematic/project.ts");
  const {files}=await compile("divider");
  const input=files.map(f=>new File([Buffer.from(f.buffer)],f.name));
  const session=new Session();
  const project=circuitProject(input);
  await session.open(project);
  const first=session.snapshot!;
  const bound=bindingFor(first)!;
  assert.ok(session.current && Object.isFrozen(bound.ticket));
  assert.equal(bound.revision,first.revision);
  assert.deepEqual(Buffer.from(await bound.pcb.arrayBuffer()),Buffer.from(files[1]!.buffer));
  assert.equal(bound.logical.get("/OUT"),"middle");
  assert.equal(bound.physical.get(objectId("middle")),"/OUT");
  for (const land of bound.byPad.values()) {
    const contact=bound.pair.onSheet(land.pad)!;
    assert.equal(contact.id,land.terminal);
    assert.ok(bound.pair.onBoard(contact).includes(land.pad));
  }
  const refresh=session.refresh();
  assert.equal(session.current,false);
  await refresh;
  const second=session.snapshot!;
  assert.ok(session.current);
  assert.equal(bindingFor({...second,data:first.data}),undefined);
  await session.open(project);
  assert.equal(bindingFor({...session.snapshot!,data:first.data}),undefined);
  session.dispose();
  assert.equal(session.current,false);
});

test("explain only unambiguous multiple sheets without reading or binding",async () => {
  const {bindingFor,circuitProject}=await import("../../apps/viewer/src/features/schematic/project.ts");
  const session=new Session();
  let reads=0;
  function file(name:string,size=1,path="") {
    const f=new File(["x"],name);
    Object.defineProperties(f,{size:{value:size},webkitRelativePath:{value:path}});
    f.arrayBuffer=async()=>{ reads++; throw Error("Unexpected read"); };
    return f;
  }
  const board=file("audio.kicad_pcb"), root=file("audio.kicad_sch"), child=file("tone.kicad_sch");
  const group=[child,board,root], net=file("audio.net"), wrong=file("tone.net");
  const missing="Missing audio.net. A single-sheet import requires a KiCad vE S-expression netlist "+
    "exported from the same revision. This viewer cannot open multiple schematic sheets. "+
    "You can inspect the PCB separately in Copper.";
  const unsupported="This viewer supports one schematic sheet per import. Selecting a matching .net file "+
    "does not enable multi-sheet import. You can inspect the PCB separately in Copper.";
  async function reject(files:File[],message="Choose matching .kicad_pcb and either .json or .kicad_sch + .net") {
    await session.open(circuitProject(files));
    assert.equal(session.diagnostics[0]?.code,"viewer.circuit");
    assert.equal(session.status,"Invalid · "+message);
    assert.equal(session.snapshot,undefined);
    assert.equal(bindingFor(session.snapshot),undefined);
    assert.equal(reads,0);
  }
  await reject(group,missing);
  await reject([wrong,...group],missing);
  await reject([net,...group],unsupported);
  const limit=16*1024*1024;
  await reject([board,root,file(child.name,limit-2)],missing);
  const full=[...group,net,...Array.from({length:14},(_,i)=>file("part"+i+".kicad_sch"))];
  await reject(full,unsupported);
  await reject([...full,file("extra.kicad_sch")]);
  await reject([...full.slice(0,3),...full.slice(4),file("extra.kicad_sch")]);
  for (const extra of [net,wrong,board,root,child,...["audio.json","audio.receipt.json","extra.txt",
    "other.kicad_pcb","Tone.kicad_sch","../child.kicad_sch","other.KICAD_SCH"].map(name=>file(name))])
    await reject([...group,net,extra]);
  for (const name of ["Audio.net","audio.NET","audio.receipt.json","audio.json"])
    await reject([...group,file(name)]);
  await reject([board,child,file("Audio.kicad_sch")]);
  await reject([board,root,file(child.name,1,"sub/"+child.name)]);
  for (const size of [0,-1,NaN,1.5,limit-1]) await reject([board,root,file(child.name,size)]);
});

test("multiple sheets clear selection despite a late read and both supported groups reopen",async () => {
  const {bindingFor,circuitProject}=await import("../../apps/viewer/src/features/schematic/project.ts");
  const {compile,sequencer,exported}=await import("../schematic-layout/examples.ts");
  const {files}=await compile("divider");
  const json=files.map(f=>new File([Buffer.from(f.buffer)],f.name));
  const {project}=await sequencer();
  const single=[".kicad_sch",".kicad_pcb",".net"].map(ext=>new File([
    ext===".net"?exported:Buffer.from(project.original("sequencer"+ext))],"sequencer"+ext));
  const session=new Session();
  await session.open(circuitProject(json));
  assert.ok(bindingFor(session.snapshot));
  session.selected=objectId("middle");
  const delayed=pending<ArrayBuffer>();
  const pcb=json[1]!, original=pcb.arrayBuffer.bind(pcb);
  pcb.arrayBuffer=()=>delayed.promise;
  const old=session.refresh();
  await session.open(circuitProject([...single,new File(["x"],"extra.kicad_sch")]));
  pcb.arrayBuffer=original;
  delayed.resolve(await original());
  await old;
  assert.match(session.status,/^Invalid · This viewer supports one schematic/);
  assert.equal(session.selected,undefined);
  assert.equal(session.snapshot,undefined);
  assert.equal(bindingFor(session.snapshot),undefined);
  for (const files of [single,json]) {
    // Simulate a declared aggregate over 16 MiB with tiny fixture payloads.
    // Supported groups still use their original per-file limit.
    Object.defineProperty(files[0]!,"size",{value:16*1024*1024});
    const source=circuitProject(files);
    for (const read of [()=>session.open(source),()=>session.refresh(),()=>session.open(source)]) {
      await read();
      assert.equal(session.status,"Current");
      assert.ok(bindingFor(session.snapshot));
    }
  }
});
