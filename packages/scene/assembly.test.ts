import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAssembly } from "../project/assembly.ts";
import { depthBuffer, frame, placement, projection } from "./assembly.ts";
import { readScene } from "./index.ts";

const transform=(translation:string[],rotation?:number[][])=>placement(readAssembly({
  version:1,pairs:[],instances:[{id:"a",design:"d",transform:{origin:["10","20","0"],translation,
    ...(rotation ? {rotation} : {})}}],
},true).instances[0]!.transform!);

test("two copies have like rear datums 13.6 mm apart and a 12 mm face gap",()=>{
  const base=transform(["0","0","0"]), panel=transform(["0","0","13.6"]);
  assert.equal(panel([10,20,0])[2]-base([10,20,1.6])[2],12);
  assert.deepEqual(panel([11,23,0]),[1,3,13.6]);
  assert.deepEqual(base([11,23,0]),[1,3,0]);
});

test("stored rear slot, asymmetric body and pads turn with the entire upright board",async()=>{
  const bytes=readFileSync(new URL("fixtures/prism.kicad_pcb",import.meta.url));
  const scene=await readScene(bytes,new Map([["marker.step",[{min:[1,2,0],max:[3,5,4]}]]]));
  const world=transform(["2","5","7"],[[1,0,0],[0,0,-1],[0,1,0]]);
  const [x,y]=scene.holes[1]!;
  assert.deepEqual(world([x,y,0]),[31,5,21]);
  assert.deepEqual(world([x,y,2]),[31,3,21]);
  assert.deepEqual(world(scene.models[1]!.vertices[6]!),[37,9,20]);
  assert.deepEqual(world(scene.models[1]!.vertices[0]!),[34,5,22]);
  const [a,b]=scene.pads.find(p=>p.side===-1 && p.size[0]>35)!.size;
  assert.deepEqual(world([a,b,0]),[31,5,21]);
});

test("rear camera reverses depth and screen Y, never stored geometry",()=>{
  const extent=frame([[-1,-1,-2],[1,1,2]]);
  const camera={yaw:0,tilt:0,zoom:1,x:0,y:0};
  const front=projection(extent,camera,100,100,1).project([0,1,2]);
  const back=projection(extent,{...camera,tilt:180},100,100,1).project([0,1,2]);
  assert.ok(front[1]>50 && back[1]<50);
  assert.equal(front[2],2);
  assert.ok(Math.abs(back[2]+2)<1e-12);
});

test("per-pixel depth and picking agree through an opening and across a tilted overlap",()=>{
  for (const reverse of [false,true]) {
    const {face,pick}=depthBuffer<string>(10,8);
    const a=()=>face([0,0,0],[10,0,0],[0,8,0],"flat",()=>true);
    const b=()=>face([0,0,-5],[10,0,5],[0,8,-5],"slope",i=>i!==8);
    if (reverse) {b();a();} else {a();b();}
    assert.equal(pick(1,2),"flat");
    assert.equal(pick(8,2),"slope");
    assert.equal(pick(8,0),"flat");
    assert.equal(pick(10,0),undefined);
  }
});
