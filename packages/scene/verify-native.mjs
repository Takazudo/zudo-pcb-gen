import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readScene } from "./index.ts";

const source = readFileSync(new URL("fixtures/prism.kicad_pcb",import.meta.url),"utf8");
const work = mkdtempSync(join(tmpdir(),"scene-"));
const cli = (...args)=>execFileSync("kicad-cli",args,{cwd:work,encoding:"utf8"});
function glb(name) {
  const data = readFileSync(join(work,name));
  assert.equal(data.toString("ascii",0,4),"glTF");
  return JSON.parse(data.toString("utf8",20,20+data.readUInt32LE(12)));
}
function close(actual,expected,tolerance=1e-6) {
  assert.equal(actual.length,expected.length);
  actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<tolerance,actual+" vs "+expected));
}
try {
  const version = cli("version").trim();
  assert.match(version,/^10\.0\.\d+/);
  writeFileSync(join(work,"empty.kicad_pcb"),source);
  const output = cli("pcb","export","glb","--user-origin","10x20mm","--cut-vias-in-body","-o","empty.glb","empty.kicad_pcb");
  assert.match(output,/File not found: marker.step/);
  const empty = glb("empty.glb");
  assert.equal(empty.meshes.length,1);
  const positions = empty.meshes[0].primitives.map(p=>empty.accessors[p.attributes.POSITION]);
  const preview = await readScene(Buffer.from(source));
  assert.equal(preview.models.filter(m=>m.fallback).length,2);
  const [x,y,right,bottom] = preview.bounds;
  close([0,1,2].map(i=>Math.min(...positions.map(a=>a.min[i]))*1000),[0,0,0]);
  const extent = [0,1,2].map(i=>Math.max(...positions.map(a=>a.max[i]))*1000);
  close([extent[0],extent[2]],[right-x,bottom-y]);
  // KiCad exports the core without both outer copper and coating layers.
  close([extent[1]],[preview.thickness],0.1);

  const marker = source.split(" (footprint")[0].replace("(thickness 2)","(thickness 4)")
    .replace("(start 10 20) (end 50 44)","(start 1 -5) (end 3 -2)") + ")";
  writeFileSync(join(work,"marker.kicad_pcb"),marker);
  cli("pcb","export","step","--board-only","--user-origin","0x0mm","-o","marker.step","marker.kicad_pcb");
  const configured=source.replaceAll("offset (xyz 0 0 0)","offset (xyz 1 -2 0.5)")
    .replaceAll("rotate (xyz 0 0 0)","rotate (xyz 0 0 90)");
  writeFileSync(join(work,"parts.kicad_pcb"),configured.replaceAll("marker.step",join(work,"marker.step")));
  cli("pcb","export","glb","--user-origin","10x20mm","-o","parts.glb","parts.kicad_pcb");
  const parts = glb("parts.glb");
  const scene = await readScene(Buffer.from(configured),new Map([["marker.step",[{min:[1,2,0],max:[3,5,4]}]]]));
  for (const model of scene.models) {
    const node = parts.nodes.find(n=>n.name===model.ref);
    const [a,b,c,d] = node.rotation ?? [0,0,0,1];
    const [tx,ty,tz] = node.translation.map(v=>v*1000);
    // Rotate the independent STEP lower corner in glTF's Y-up frame.
    const u=1,v=0,w=-2;
    const i=2*(b*w-c*v),j=2*(c*u-a*w),k=2*(a*v-b*u);
    const world = [x+tx+u+d*i+b*k-c*j,y+tz+w+d*k+a*j-b*i,ty+v+d*j+c*i-a*k];
    close(world.slice(0,2),model.vertices[0].slice(0,2));
    close([world[2]],[model.vertices[0][2]],0.1);
  }
  const visible=source.replace('"marker.step"','"marker.step" (hide no)')
    .replace('(model "marker.step" (offset','(model "marker.step" (hide yes) (offset');
  writeFileSync(join(work,"visibility.kicad_pcb"),visible.replaceAll("marker.step",join(work,"marker.step")));
  cli("pcb","export","glb","-o","visibility.glb","visibility.kicad_pcb");
  const refs=glb("visibility.glb").nodes.map(node=>node.name).filter(name=>/^D[12]$/.test(name));
  assert.deepEqual(refs,["D1"]);
  const approved=new Map([["marker.step",[{min:[1,2,0],max:[3,5,4]}]]]);
  assert.deepEqual((await readScene(Buffer.from(visible),approved)).models.map(m=>m.ref),refs);

  for (const [kind,geometry,xMax] of [["rect","(start 6 4) (end 9 6)",17],["circle","(center 7 5) (end 8 5)",16]]) {
    const cutout='(fp_'+kind+' '+geometry+' (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts"))';
    const stock=source.replace('(pad "1"',cutout+' (pad "1"');
    writeFileSync(join(work,kind+".kicad_pcb"),stock);
    cli("pcb","export","glb","--user-origin","10x20mm","--board-only","-o",kind+".glb",kind+".kicad_pcb");
    const exported=glb(kind+".glb");
    const walls=exported.meshes[0].primitives.map(p=>exported.accessors[p.attributes.POSITION])
      .filter(a=>a.min[0]>.013 && a.max[0]<.018 && a.max[1]-a.min[1]>.0018);
    assert.ok(walls.length>0);
    close([Math.min(...walls.map(a=>a.min[0]))*1000,Math.max(...walls.map(a=>a.max[0]))*1000],[14,xMax]);
    await assert.rejects(readScene(Buffer.from(stock)),/footprint Edge.Cuts/);
  }
  console.log({version,extent,models:scene.models.length,refs,cutouts:2});
} finally {
  rmSync(work,{recursive:true,force:true});
}
