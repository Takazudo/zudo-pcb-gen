import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { readScene, type Manifest } from "./index.ts";

const board = readFileSync(new URL("fixtures/prism.kicad_pcb", import.meta.url), "utf8");
const read = (source = board, manifest?: Manifest) => readScene(new TextEncoder().encode(source), manifest);

test("native stored coordinates stay in the board frame including rear slot", async () => {
  const scene = await read();
  assert.deepEqual(scene.bounds, [10,20,50,44]);
  assert.equal(scene.thickness,2);
  assert.deepEqual(scene.holes, [[20,29,2,2,0],[39,34,3,1,270],[30,29,1,1,0]]);
  assert.deepEqual(scene.silk.map(s=>s.side), [1,-1]);
  assert.equal(scene.models.filter(m=>m.fallback).length,2);
  assert.equal(scene.pads.length,6);
  assert.deepEqual(scene.pads.map(p=>p.open),[true,true,true,true,false,false]);
});

test("approved asymmetric body uses the footprint origin and turns over on the rear", async () => {
  const manifest: Manifest = new Map([["marker.step", [{min:[1,2,0],max:[3,5,4]}]]]);
  const {models} = await read(board,manifest);
  assert.deepEqual(models.map(m=>m.vertices[0]),[[19,26,2],[42,35,0]]);
  assert.deepEqual(models.map(m=>m.vertices[6]),[[21,23,6],[45,33,-4]]);
  assert.equal(models.some(m=>m.fallback),false);
  const other = await read(board.replace("marker.step","../marker.step"),manifest);
  assert.equal(other.models[0]?.fallback,true);
});

test("unsupported edges do not silently produce rectangular stock", async () => {
  await assert.rejects(read(board.replace("gr_rect","gr_line")),/outline/);
});

test("a shuffled closed outline uses connectivity rather than source order", async () => {
  const lines = [
    [50,44,50,20],[10,20,10,44],[50,20,10,20],[10,44,50,44],
  ].map(([x,y,u,v])=>`(gr_line (start ${x} ${y}) (end ${u} ${v}) (layer "Edge.Cuts"))`);
  const polygon = board.replace(/\(gr_rect .*/,lines.join("\n"));
  const scene = await read(polygon);
  assert.deepEqual(scene.outline,[[50,44],[50,20],[10,20],[10,44]]);
  await assert.rejects(read(polygon.replace(lines[1]!,"")),/outline/);
});

test("model-local scale, clockwise rotation and offset precede the rear flip", async () => {
  const source = board.replaceAll("scale (xyz 1 1 1)","scale (xyz 2 1 1)")
    .replaceAll("rotate (xyz 0 0 0)","rotate (xyz 0 0 90)")
    .replaceAll("offset (xyz 0 0 0)","offset (xyz 1 -2 0.5)");
  const {models} = await read(source,new Map([["marker.step",[{min:[1,2,0],max:[3,5,4]}]]]));
  assert.deepEqual(models.map(m=>m.vertices[0]),[[21,32,2.5],[36,33,-0.5]]);
});

test("invalid input and absent thickness are distinct", async () => {
  await assert.rejects(read("broken"),/Invalid/);
  const scene = await read(board.replace("(thickness 2)",""));
  assert.equal(scene.thickness,1.6);
  assert.ok(scene.warnings.includes("Thickness assumed"));
});

for (const geometry of ["fp_rect (start 6 4) (end 9 6)", "fp_circle (center 7 5) (end 8 5)"]) {
  test("footprint cutout cannot silently disappear: "+geometry, async () => {
    const cutout = "("+geometry+' (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts"))';
    await assert.rejects(read(board.replace('(pad "1"',cutout+' (pad "1"')),/footprint Edge.Cuts/);
  });
}

for (const [before,after] of [["start 13 24","start bad 24"],["end 21 24","end 21 Infinity"],
  ["width 0.4","width 0"],["width 0.4","width -1"],["width 0.4","width NaN"]] as const) {
  test("reject invalid silk "+after, async () => {
    await assert.rejects(read(board.replace(before,after)),/silk/i);
  });
}

test("model visibility is a boolean, including missing model placeholders", async () => {
  const source=board.replace('"marker.step"','"marker.step" (hide no)')
    .replace('(model "marker.step" (offset','(model "marker.step" (hide yes) (offset');
  assert.deepEqual((await read(source)).models.map(m=>m.ref),["D1"]);
  await assert.rejects(read(source.replace("hide no","hide maybe")),/visibility/);
});
