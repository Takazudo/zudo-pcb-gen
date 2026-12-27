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
