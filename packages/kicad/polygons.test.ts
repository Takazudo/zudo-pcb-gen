import assert from "node:assert/strict";
import test from "node:test";
import { projectId, request } from "../contracts/index.ts";
import { importProject } from "./index.ts";

function graphic(layer:string, assignment="") {
  return `(gr_poly (pts (xy 2 4) (xy 7 4) (xy 4 8)) (stroke (width 0) (type solid))
    (fill solid) (layer "${layer}") ${assignment})`;
}
async function parse(body:string, modern=false) {
  const bytes = new TextEncoder().encode(`(kicad_pcb (version ${modern?20260206:20240108})
    (layers (0 "F.Cu" signal) (${modern?4:1} "In1.Cu" signal) (${modern?6:2} "In2.Cu" signal)
      (${modern?2:31} "B.Cu" signal))
    ${modern?'(net "007")':'(net 0 "") (net 7 "007")'} ${body})`);
  const result = await importProject(request(projectId("art"),1,0),"art",new Map([["art.kicad_pcb",bytes]]));
  if (!result.ok) throw Error(result.diagnostics[0].message);
  assert.deepEqual(result.snapshot.data.original("art.kicad_pcb"),bytes);
  return result.snapshot.data.board!;
}

test("root graphics retain only distinct layer and assignment evidence, including numeric-looking names",async()=>{
  for (const modern of [false,true]) {
    const net = modern?'(net "007")':"(net 7)";
    const layers = ["F.Cu","In1.Cu","B.Cu","F.Mask","B.Mask","F.SilkS","B.SilkS"];
    const board = await parse(graphic("F.Cu",net).repeat(100)+graphic("In1.Cu",net)+
      graphic("B.Cu",modern?'(net "")':"(net 0)")+layers.slice(3).map(l=>graphic(l)).join("")+
      graphic("Edge.Cuts")+graphic("F.Fab"),modern);
    assert.deepEqual(board.omittedPolygons,{layers,nets:["007"],unassignedCopper:true});
    assert.deepEqual(board.nets,["007"]);
    assert.equal(board.outlines.length,1);
    assert.equal(board.outlines[0]?.points.length,3);
    assert.deepEqual(board.zones,[]);
  }
  const modern = await parse(graphic("B.Cu",'(net "LOCAL")'),true);
  assert.deepEqual(modern.nets,["007","LOCAL"]);
  assert.deepEqual(modern.omittedPolygons.nets,["LOCAL"]);
});

test("every supplied polygon net name must agree with the assignment",async()=>{
  for (const modern of [false,true]) {
    const assigned = modern?'(net "007")':'(net 7 "007")';
    const empty = modern?'(net "")':'(net 0 "")';
    const board = await parse(graphic("F.Cu",assigned+' (net_name "007")')+
      graphic("B.Cu",empty+' (net_name "")'),modern);
    assert.deepEqual(board.omittedPolygons,{layers:["F.Cu","B.Cu"],nets:["007"],unassignedCopper:true});
    for (const declaration of [empty+' (net_name "007")',assigned+' (net_name "")',
      assigned+' (net_name "007") (net_name "007")',assigned+' (net_name "007" "OTHER")',
      '(net_name "007")']) {
      await assert.rejects(parse(graphic("F.Cu",declaration),modern),/net/i);
    }
  }
  for (const declaration of ['(net 7 "WRONG") (net_name "007")','(net 7 "007" "WRONG")']) {
    await assert.rejects(parse(graphic("F.Cu",declaration)),/net/i);
  }
});

test("omitted copper validates assignments and layers without interpreting artwork vertices",async()=>{
  for (const net of ['(net "LOCAL")',"(net 8)",'(net 7 "WRONG")','(net 7) (net_name "WRONG")',
    "(net 7) (net 7)","(net)"]) {
    await assert.rejects(parse(graphic("F.Cu",net)),/net/i);
  }
  await assert.rejects(parse(graphic("F.Cu","(net 8)"),true),/Unknown net/);
  await assert.rejects(parse(graphic("In9.Cu")),/layer/);
  await assert.rejects(parse(graphic("F.Cu",'(layer "B.Cu")')),/Duplicate layer/);
  const opaque = graphic("F.Mask").replace("(xy 4 8)","(future_vertex 4 8)");
  assert.deepEqual((await parse(opaque)).omittedPolygons.layers,["F.Mask"]);
  await assert.rejects(parse(opaque.replace("F.Mask","Edge.Cuts")),/Unsupported polygon vertex/);
});
