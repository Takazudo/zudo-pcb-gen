import assert from "node:assert/strict";
import test from "node:test";
import { example } from "../board-generator/examples.ts";
import { updateBoard } from "../board-generator/index.ts";
import { mmToNm, objectId, projectId, request, sameRevision } from "../contracts/index.ts";
import { compileProject, ProjectError, readProject, readView, toView, worldPoint, type View } from "./index.ts";
import { divider, twoBoard } from "./examples.ts";
import { separateBoards } from "./dogfood-examples.ts";
import { encode } from "./check.ts";
import { derive } from "./view.ts";

const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
const front = "boards/front/board.json", circuit = "circuits/divider.json", assembly = "assembly.json";
function edit(recipe = divider) {
  const { manifestBytes, resources } = recipe();
  const manifest = decode(manifestBytes);
  const file = (path: string) => decode(resources.get(path)!);
  const save = (path: string, data: unknown) => resources.set(path, encode(data));
  const build = async () => compileProject(await readProject(encode(manifest), resources));
  const view = async () => readView(toView(await build()));
  return { manifest, file, save, resources, build, view };
}

function counts(view: View) {
  const board = view.boards[0]!;
  return Object.fromEntries(board.nets.map(net => [view.nets.find(n => n.id === net.id)!.name, net.groups.length]));
}

test("public entry point snapshots exact bytes, binds requests and yields deterministic JSON", async () => {
  const { manifestBytes, resources } = twoBoard();
  const ticket = request(projectId("stack"), 3, 7);
  const pending = readProject(manifestBytes, resources, ticket);
  manifestBytes.fill(0);
  resources.get(front)!.fill(0);
  const project = await pending;
  const snapshot = await compileProject(project);
  assert.equal(snapshot.origins.length,5);
  assert.equal(snapshot.revision.sequence,7);
  const view = toView(snapshot);
  const json = JSON.stringify(view);
  assert.equal(JSON.stringify(toView(await compileProject(project))),json);
  assert.deepEqual(readView(json),view);
  assert.deepEqual(readView(encode(view)),view);
  assert.notEqual(readView(view).reverse,view.reverse);
  assert.doesNotMatch(json,/\.json|kicad_|\.pretty|\(footprint|\bpath\b|vendor|notes|native|uuid|\/OUT/i);
  const fresh = twoBoard();
  const revision = async () => (await readProject(fresh.manifestBytes,fresh.resources,ticket)).revision;
  fresh.resources.set("ignored",encode({}));
  assert(sameRevision(await revision(),snapshot.revision));
  for (const key of fresh.resources.keys()) {
    if (key === "ignored") continue;
    const old = fresh.resources.get(key)!;
    fresh.resources.set(key,new Uint8Array([...old,32]));
    assert.notEqual((await revision()).manifest,snapshot.revision.manifest);
    fresh.resources.set(key,old);
  }
  await assert.rejects(readProject(fresh.manifestBytes,fresh.resources,request(projectId("other"),0,0)));
});

test("divider retains routes when upper moves, and dropping the return via is a separate failure", async () => {
  const p = edit();
  const base = await p.view();
  assert.deepEqual(counts(base),{ IN:1, OUT:1, GND:1 });
  const b = base.boards[0]!;
  assert.equal(b.copper.filter(c => c.kind === "track").length,6);
  const pad = b.copper.find(c => c.id === "pad:front:stage:upper:chip:1")!;
  assert(pad.kind === "pad");
  const binding = base.reverse.find(r => r.part === "stage:upper")!.pins.find(p => p.pin === pad.pin)!;
  assert.deepEqual(binding.pads,[pad.id]);
  assert.deepEqual(b.graph.find(row => row.id === pad.id)!.neighbors,["board:front:segment:feed"]);
  const layout = p.file(front);
  layout.placements.find((row: {component:string}) => row.component === "upper").at[1] = "74";
  p.save(front,layout);
  const moved = await p.view();
  assert.deepEqual(counts(moved),{ IN:2, OUT:2, GND:1 });
  assert.deepEqual(moved.boards[0]!.copper.filter(c => c.kind !== "pad"),b.copper.filter(c => c.kind !== "pad"));
  assert.equal(moved.diagnostics.filter(d => d.category === "continuity").length,2);
  const original = example("divider").layout;
  p.save(front,{ ...original, vias:original.vias.filter(v => v.id !== "up") });
  assert.deepEqual(counts(await p.view()),{ IN:1, OUT:2, GND:1 });
});

test("rename, circuit relocation and sheet-only presentation preserve source identity and PCB geometry", async () => {
  const p = edit();
  const original = await p.build();
  const source = p.file(circuit);
  source.components[0].ref = "R17";
  source.components.reverse();
  source.nets.reverse();
  p.manifest.circuits[0].file = "circuits/relocated.json";
  p.save("circuits/relocated.json",source);
  const changed = await p.view();
  assert.equal(changed.parts.find(part => part.id === "stage:upper")!.ref,"R17");
  assert.deepEqual(changed.objects,toView(original).objects);
  assert.deepEqual(changed.reverse,toView(original).reverse);
  assert.deepEqual(changed.boards,toView(original).boards);
  p.manifest.sheets = [{ id:"second",title:"Input",parts:["stage:lower","stage:upper"] }];
  const pages = await p.view();
  assert.notEqual(pages.revision.manifest,changed.revision.manifest);
  assert.notDeepEqual(pages.sheets,changed.sheets);
  assert.deepEqual(pages.boards,changed.boards);
  const { projection, generation } = original.data.boards[0]!;
  const result = await updateBoard(generation.receipt.revision,projection.circuit,{
    ...projection, receipt:generation.receipt, pcb:new TextEncoder().encode(generation.pcb.text+" "),
  });
  assert(!result.ok);
  assert.equal(result.diagnostics[0].code,"board.diverged");
});

function double() {
  const p = edit();
  const refs = { upper:"R3",lower:"R4",input:"TP4",return:"TP5",tap:"TP6" };
  const layout = example("divider").layout;
  const ports = [{ id:"zero", net:"ground", component:"return", pin:"tip" }];
  const board = p.file(front);
  board.outline.end[0] = "196";
  board.placements = [];
  board.segments = [];
  board.vias = [];
  p.manifest.blocks = [];
  for (const [block,delta] of [["left",0],["right",50]] as const) {
    const move = (xy: readonly string[]) => [String(Number(xy[0])+delta),xy[1]];
    p.manifest.blocks.push({ id:block, circuit:"divider", board:"front", ports, refs:delta?refs:{} });
    p.manifest.sheets.push({ id:block, parts:layout.placements.map(row => block+":"+row.component) });
    for (const row of layout.placements) board.placements.push({ ...row, component:block+":"+row.component, at:move(row.at) });
    for (const s of layout.segments) board.segments.push({ ...s, id:block+s.id, net:block+":"+s.net,
      start:move(s.start),end:move(s.end) });
    for (const v of layout.vias) board.vias.push({ ...v,id:block+v.id,net:block+":"+v.net,at:move(v.at) });
  }
  p.save(front,board);
  return p;
}

test("two pages, two repeated blocks, one design. Only explicit bindings join local signals", async () => {
  const p = double();
  const view = await p.view();
  assert.equal(view.boards.length,1);
  assert.equal(view.sheets.length,2);
  assert.equal(view.nets.length,6);
  assert.equal(view.nets.filter(n => n.name === "GND").length,2);
  p.manifest.links = [{ id:"shared",from:"left:zero",to:"right:zero" }];
  const joined = await p.view();
  assert.equal(joined.nets.length,5);
  assert.equal(joined.links[0]!.state,"local");
  assert.equal(counts(joined).GND,2);
  delete p.manifest.blocks[1].refs;
  await assert.rejects(p.build,/Duplicate/);
});

test("separate graphs and actual occurrence pairs survive equal refs and a spanning sheet", async () => {
  const p = edit(twoBoard);
  const view = await p.view();
  assert.deepEqual(view.links.map(l => l.state),["paired","paired"]);
  assert.equal(view.parts.filter(part => part.ref === "R1").length,2);
  assert.deepEqual(new Set(view.sheets[0]!.parts.map(id => id.split(":")[0])),new Set(["front","core"]));
  for (const board of view.boards) {
    const local = new Set(board.copper.map(c => c.id));
    assert(board.graph.every(row => row.neighbors.every(id => local.has(id))));
    assert.equal(board.thickness,1600000);
  }
  const t = view.assembly!.instances.find(i => i.id === "panel")!.transform!;
  assert.equal(t.translation[2]-view.boards[0]!.thickness,12000000);
  assert.deepEqual(worldPoint(t,[mmToNm("117"),mmToNm("71"),mmToNm("1.6")]),[7000000,-6000000,15200000]);
  const a = p.file(assembly);
  a.instances.push({ id:"spare",design:"front" });
  p.save(assembly,a);
  const repeated = await p.view();
  assert.equal(repeated.boards.length,2);
  assert.equal(repeated.assembly!.instances.length,3);
  assert.equal(repeated.assembly!.instances.at(-1)!.transform,null);
  assert(repeated.links.every(l => l.state === "missing"));
  a.instances.pop();
  a.pairs.push({ from:"panel:front:out",to:"base:core:return" });
  p.save(assembly,a);
  assert((await p.view()).links.every(l => l.state === "ambiguous"));
  a.pairs.pop();
  [a.pairs[0].to,a.pairs[1].to] = [a.pairs[1].to,a.pairs[0].to];
  p.save(assembly,a);
  const crossed = await p.view();
  assert(crossed.links.every(l => l.state === "crossed"));
  assert.deepEqual(crossed.boards,view.boards);
  delete p.manifest.assembly;
  assert((await p.view()).links.every(l => l.state === "missing"));
});

test("block defaults and component overrides require explicit terminals on both sides of a split", async () => {
  const p = edit(twoBoard);
  const d = p.file(circuit);
  const components = ["one","two","three","four"].map((id,i) => ({...d.components[2], id,ref:"TP"+(i+1)}));
  p.save(circuit,{ ...d, components, constraints:[],nets:[{ id:"signal", name:"IN",
    terminals:components.map(c => ({ component:c.id,pin:"tip" })) }] });
  p.manifest.sheets = [];
  p.manifest.blocks = [{ id:"group", circuit:"divider", board:"front", assignments:{three:"core", four:"core"},
    ports:["one","three"].map(id => ({ id, component:id, pin:"tip", net:"signal" })) }];
  p.manifest.links = [];
  delete p.manifest.assembly;
  for (const [path,ids] of [[front,["one","two"]],["boards/core/board.json",["three","four"]]] as const)
    p.save(path,{ ...p.file(front),segments:[],vias:[],placements:ids.map((component,i) =>
      ({ component,at:[String(110+i*10),"70"],clockwise:0 })) });
  await assert.rejects(p.build,/boundary link/);
  p.manifest.links.push({ id:"wire",from:"group:one",to:"group:three" });
  const v = await p.view();
  assert.equal(v.boards.length,2);
  assert.equal(v.links[0]!.state,"missing");
  assert.equal(v.nets.length,2);
});

test("circuit-only and partial model evidence stay distinct", async () => {
  const p = edit();
  const original = await p.view();
  assert.equal(original.boards[0]!.modelStatus,"missing");
  p.manifest.settings = { models:[
    { part:"stage:upper",library:"ZudoSynthetic:R_Wide",size:["4","2","0.9"] },
    { part:"stage:lower",library:"ZudoSynthetic:C_Narrow",size:["4","2","0.9"] },
  ] };
  const partial = await p.view();
  assert.notEqual(original.revision.manifest,partial.revision.manifest);
  assert.equal(partial.boards[0]!.modelStatus,"partial");
  assert(partial.diagnostics.some(d => d.code === "project.models.mismatch"));
  delete p.manifest.settings;
  delete p.manifest.blocks[0].board;
  p.manifest.boards = [];
  const snapshot = await p.build();
  assert.equal(snapshot.data.unassigned.length,1);
  const v = readView(toView(snapshot));
  assert.equal(v.boards.length,0);
  assert.equal(v.parts.length,5);
  assert(v.reverse.every(r => r.pins.every(pin => !pin.pads.length)));
  assert(!v.diagnostics.some(d => d.category === "correspondence"));
});

test("invalid author resources fail with diagnostics and a source origin", async () => {
  const cases: ((p: ReturnType<typeof edit>) => void)[] = [
    p => { p.manifest.version = 3; },
    p => { p.manifest.circuits[0].file = "circuits/../divider.json"; },
    p => { p.manifest.circuits.push({ ...p.manifest.circuits[0],id:"duplicate" }); },
    p => { p.resources.delete(assembly); },
    p => { p.resources.delete(front); },
    p => { p.manifest.boards[0].file = "boards/core/board.json"; },
    p => { p.manifest.blocks[0].assignments = { lower:"absent" }; },
    p => { p.manifest.blocks[0].refs = { unknown:"R10" }; },
    p => { p.manifest.blocks[0].circuit = "absent"; },
    p => { p.manifest.blocks[0].ports[0].component = "lower"; },
    p => { p.manifest.sheets[0].nets = []; },
    p => { p.manifest.sheets[0].parts = ["unknown:lower"]; },
    p => { p.manifest.links[0].to = p.manifest.links[0].from; },
    p => { p.save(front,{ ...p.file(front),version:2 }); },
    p => { p.save(front,{ ...p.file(front),notes:"extra" }); },
    p => { p.save(front,{ ...p.file(front),placements:[] }); },
    p => { const b = p.file(front); b.segments[0].net = "core:supply"; p.save(front,b); },
    p => { const b = p.file(front); b.placements[0].at[0] = "100mm"; p.save(front,b); },
    p => { const b = p.file(front); b.placements[0].clockwise = 45; p.save(front,b); },
    p => { const b = p.file(front); b.stackup.thickness = 1.6; p.save(front,b); },
    p => { const a = p.file(assembly); a.instances[0].design = "unknown"; p.save(assembly,a); },
    p => { const a = p.file(assembly); a.instances.push(a.instances[0]); p.save(assembly,a); },
    p => { const a = p.file(assembly); a.pairs[0].to = "panel:core:out"; p.save(assembly,a); },
    p => { const a = p.file(assembly); a.pairs.push(a.pairs[0]); p.save(assembly,a); },
    p => { p.save(circuit, { ...p.file(circuit),version:"2" }); },
    p => { p.resources.set(front,new TextEncoder().encode('{"version":1,"ver\\u0073ion":1}')); },
  ];
  for (const change of cases) {
    const p = edit(twoBoard);
    change(p);
    await assert.rejects(p.build, e => e instanceof ProjectError && !!e.diagnostic.origin, change.toString());
  }
  const p = edit();
  p.manifest.blocks[0].id = "longscopedidentifier";
  const d = p.file(circuit);
  d.symbols[0].id = "longsymbolname";
  d.components[0].symbol = d.components[1].symbol = "longsymbolname";
  p.save(circuit,d);
  await assert.rejects(p.build,/projection exceeds/);
});

test("boards follow the project file while origins and board files stay the same", async () => {
  const build = async (ids: string[]) => {
    const { manifestBytes, resources } = separateBoards(["in", "out", "hit"]);
    const manifest = decode(manifestBytes);
    manifest.boards = ids.map(id => manifest.boards.find((b: { id: string }) => b.id === id));
    return compileProject(await readProject(encode(manifest), resources));
  };
  const files = (s: Awaited<ReturnType<typeof build>>) =>
    new Map(s.data.boards.map(b => [b.id, b.generation.pcb.text]));
  const first = await build(["in", "out", "hit"]), second = await build(["hit", "out", "in"]);
  for (const [snapshot, ids] of [[first, ["in", "out", "hit"]], [second, ["hit", "out", "in"]]] as const) {
    const view = readView(JSON.stringify(toView(snapshot)));
    assert.deepEqual(view.boards.map(b => b.id), ids);
    assert.deepEqual([...new Set(view.inventory.map(row => row.board))], ids);
    assert.deepEqual(snapshot.origins.map(o => o.source).filter(s => s.startsWith("board:")), ["board:hit", "board:in", "board:out"]);
  }
  for (const [id, text] of files(first)) assert.equal(files(second).get(id), text);
});

test("transform rejects reflections, scale, skew, unit errors and world overflow", async () => {
  const variants = [
    { rotation:[[-1,0,0],[0,1,0],[0,0,1]] }, { rotation:[[2,0,0],[0,1,0],[0,0,1]] },
    { rotation:[[1,1,0],[0,1,0],[0,0,1]] }, { rotation:[[1,0,0],[1,0,0],[0,0,1]] },
    { translation:[1,0,0] }, { origin:["0","0","0.0000001"] }, { translation:["9007199254.740991","0","0"] },
  ];
  for (const change of variants) {
    const p = edit(twoBoard);
    const a = p.file(assembly);
    Object.assign(a.instances[0].transform,change);
    p.save(assembly,a);
    await assert.rejects(p.build,ProjectError);
  }
});

test("portable input rejects forged geometry, indices, scope, methods and extra data", async () => {
  const view = await edit(twoBoard).view();
  const mutations: ((v: ReturnType<typeof decode>) => void)[] = [
    v => { v.version = 2; }, v => { v.revision.epoch = -1; },
    v => { v.revision.manifest = "x"; }, v => { v.notes = "unsolicited"; },
    v => { v.boards[0].thickness = Infinity; }, v => { v.boards[0].end = [0,0]; },
    v => { v.boards[0].models[0].size[0] = -1; }, v => { v.boards[0].copper[0].width = -1; },
    v => { v.boards[0].copper[0].net = v.boards[1].copper[0].net; },
    v => { v.boards[0].copper.at(-1).pin = v.parts[0].pins[0].id; },
    v => { v.boards[0].graph[0].neighbors.push("ghost"); }, v => { v.boards[0].nets[0].groups = []; },
    v => { v.reverse[0].pins[0].pads = []; }, v => { v.sheets[0].wires[0].x = -5; },
    v => { v.objects.pop(); }, v => { v.parts[0].pins[0].id = "unknown"; },
    v => { v.assembly.instances[0].transform.rotation[0][0] = -1; },
    v => { v.links[0].to = "invalid:target"; }, v => { v.diagnostics = []; },
    v => { v.parts[0].callback = () => 0; }, v => { v.self = v; },
    v => { Object.defineProperty(v,"notes",{ get:() => "no" }); },
  ];
  for (const change of mutations) {
    const v = structuredClone(view);
    change(v);
    assert.throws(() => readView(v),change.toString());
  }
  assert.throws(() => readView('{"version":1,"version":1}'),/Duplicate/);
});

test("a board-local port cannot secretly serve as an assembly endpoint", async () => {
  const p = double();
  const d = example("divider").layout;
  p.manifest.boards.push({ id:"core",file:"boards/core/board.json" });
  p.save("boards/core/board.json",d);
  p.manifest.blocks.push({ id:"core", circuit:"divider",board:"core",ports:p.manifest.blocks[0].ports });
  p.manifest.blocks[1].ports = [...p.manifest.blocks[1].ports,
    { id:"hot",component:"input",pin:"tip",net:"supply" }];
  p.manifest.links = [{ id:"shared",from:"left:zero",to:"right:zero" },
    { id:"other",from:"right:hot",to:"core:zero" }];
  p.manifest.assembly = "assembly.json";
  p.save(assembly,{ version:1,instances:[{ id:"panel",design:"front" },{ id:"base",design:"core" }],
    pairs:[{ from:"panel:left:zero",to:"base:core:zero" }] });
  await assert.rejects(p.build,/Unexpected assembly port/);
});

test("portable labels and synthetic pad dimensions must match design evidence", async () => {
  const view = await edit().view();
  const renamed = structuredClone(view);
  renamed.boards[0]!.names[0]!.name = "GHOST";
  assert.throws(() => readView(renamed));
  const resized = structuredClone(view);
  const pad = resized.boards[0]!.copper.find(c => c.kind === "pad" && c.shape === "rect")!;
  assert(pad.kind === "pad");
  pad.width = mmToNm("0.2");
  assert.throws(() => readView(resized));
});

function withoutTap() {
  const p = edit();
  p.manifest.blocks[0].assignments = { tap:null };
  const layout = p.file(front);
  layout.placements = layout.placements.filter((p: { component:string }) => p.component !== "tap");
  p.save(front,layout);
  return p;
}

test("an unassigned divider tap remains on the original three-terminal schematic wire", async () => {
  const before = await edit().view(), after = await withoutTap().view();
  const tap = "pin:stage:tap:point:tip";
  const wire = (v: View) => v.sheets[0]!.wires.find(w => w.taps.some(key => key === tap))!;
  assert.equal(wire(after).taps.length,3);
  assert.deepEqual(wire(after),wire(before));
  assert.equal(after.signals.length,3);
  assert.equal(after.parts.find(p => p.id === "stage:tap")!.pins[0]!.signal,wire(after).net);
  assert.deepEqual(after.sheets,before.sheets);
  assert(!after.inventory.some(entry => entry.part === "stage:tap"));
  assert.deepEqual(after.reverse.find(r => r.part === "stage:tap")!.pins[0]!.pads,[]);
  const local = after.boards[0]!.nets.find(n => n.id.endsWith(":middle"))!;
  assert.equal(local.groups.flat().length,2);
});

test("a partial block keeps reference scopes per board without duplicate compiler refs", async () => {
  const p = withoutTap();
  const d = p.file(circuit);
  const { circuit: parallel, layout } = example("parallel");
  const rc = decode(parallel);
  for (const key of ["components","symbols","footprints","nets","constraints"]) d[key].push(...rc[key]);
  p.save(circuit,d);
  p.manifest.boards.push({ id:"core",file:"boards/core/board.json" });
  p.save("boards/core/board.json",layout);
  const block = p.manifest.blocks[0];
  block.assignments = { tap:null,bleed:"core",shunt:"core" };
  block.refs = { bleed:"R1",tap:"TP7" };
  const snapshot = await p.build();
  const v = readView(toView(snapshot));
  assert.deepEqual(v.parts.filter(p => p.ref === "R1").map(p => p.board).sort(),["core","front"]);
  const refs = snapshot.data.unassigned[0]!.compilation.circuit.components.map(c => c.ref);
  assert.equal(new Set(refs).size,refs.length);
  assert.equal(v.parts.find(p => p.id === "stage:tap")!.ref,"TP7");
  assert.equal(v.inventory.filter(row => row.ref === "R1").length,2);
  block.refs.lower = "R1";
  await assert.rejects(p.build,/Duplicate/);
});

test("portable repeated definitions reject inconsistent values even for unassigned blocks", async () => {
  const p = edit();
  p.manifest.boards = [];
  p.manifest.blocks = ["left","right"].map(id => ({ id,circuit:"divider" }));
  const v = structuredClone(await p.view());
  v.parts.find(part => part.id === "right:upper")!.value = "33k";
  assert.throws(() => readView(v));
});

test("a symbol's actual pin IDs must agree with its numbers across component occurrences", async () => {
  const p = edit();
  p.manifest.boards = [];
  delete p.manifest.blocks[0].board;
  const v = structuredClone(await p.view());
  const [a,b] = v.parts.find(part => part.id === "stage:upper")!.pins;
  [a!.number,b!.number] = [b!.number,a!.number];
  assert.throws(() => readView(v));
});

test("portable matched status needs independent component evidence on this board", async () => {
  const original = await edit().view();
  for (const override of [{ value:"33k" },{ ref:"R17" }]) {
    const v = structuredClone(original);
    Object.assign(v.parts.find(p => p.id === "stage:upper")!,override);
    assert.throws(() => readView(v));
  }
});

test("portable geometry rejects coincident same-net vias even with consistent contact indices", async () => {
  const v = structuredClone(await edit().view());
  const copper = v.boards[0]!.copper;
  const via = copper.find(c => c.kind === "via")!;
  copper.push({ ...via, id:objectId("board:front:via:duplicate") });
  const rebuilt = derive(v);
  assert.throws(() => readView(rebuilt),/overlaps the envelope/);
});

test("portable readback checks each assigned component and terminal against its own board", async () => {
  const original = await edit(twoBoard).view();
  const mutations: ((v: View) => void)[] = [
    v => { v.inventory.pop(); },
    v => { v.inventory[0]!.value = "33k"; },
    v => { v.inventory[0]!.board = "core"; },
    v => { v.inventory[0]!.footprint = "ZudoSynthetic:R_Narrow"; },
    v => { v.inventory[0]!.terminals[0]!.number = "2"; },
    v => { v.symbols[0]!.pins[0]!.id = "made-up"; },
    v => { v.parts[0]!.pins[0]!.signal = objectId("signal:unknown"); },
  ];
  for (const mutate of mutations) {
    const v = structuredClone(original);
    mutate(v);
    assert.throws(() => readView(JSON.stringify(v)),mutate.toString());
  }
});

test("portable readback applies author envelope checks to overlapping same-net display pads", async () => {
  const v = structuredClone(await edit().view());
  const b = v.boards[0]!;
  const tap = b.copper.find(c => c.id === "pad:front:stage:tap:probe:1");
  const upper = b.copper.find(c => c.id === "pad:front:stage:upper:chip:2");
  assert(tap?.kind === "pad" && upper?.kind === "pad" && tap.net === upper.net);
  b.models.find(m => m.part === "stage:tap")!.at = tap.at = upper.at;
  assert.throws(() => readView(derive(v)),/overlaps the envelope/);
});
