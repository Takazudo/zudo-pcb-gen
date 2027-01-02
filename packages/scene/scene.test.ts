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

const identified=board.replace("(segment ", '(segment (uuid "1064a0ff-69af-486b-b48a-8bddca000057") ');
const contour = (...edges:string[]) => read(identified.replace(/\(gr_rect .*/,
  edges.map(edge=>'('+edge+' (layer "Edge.Cuts"))').join("\n")));
const circle = "gr_circle (center 30 32) (end 33 36)";
const rect = "gr_rect (start 10 20) (end 50 44)";

test("mixed shuffled edges reverse the arc and preserve drills, units and trace identities", async ()=>{
  const scene=await contour(circle,
    "gr_line (start 10 20) (end 50 20)",
    "gr_line (start 10 44) (end 50 44)",
    "gr_arc (end 50 20) (start 50 44) (mid 62 32)",
    "gr_line (start 10 44) (end 10 20)");
  assert.deepEqual(scene.bounds,[10,20,62,44]);
  assert.deepEqual(scene.outline.slice(0,2),[[10,20],[50,20]]);
  assert.ok(scene.outline[2]![0]>50 && scene.outline[2]![1]>20);
  assert.deepEqual(scene.outline.slice(-2),[[50,44],[10,44]]);
  assert.equal(scene.cutouts.length,1);
  assert.deepEqual(scene.cutouts[0]![0],[33,36]);
  assert.ok(scene.cutouts[0]!.every(([x,y])=>Math.abs(Math.hypot(x-30,y-32)-5)<1e-9));
  const original=await read(identified);
  assert.ok(scene.traces[0]?.id);
  assert.deepEqual(scene.holes,original.holes);
  assert.deepEqual(scene.traces.map(t=>t.id),original.traces.map(t=>t.id));
  assert.ok(scene.warnings.some(w=>w.includes("Curved outline")));
});

test("two arcs with shared endpoints, major arc and full circle preserve extrema", async ()=>{
  const pair=await contour("gr_arc (start -5.25 1) (mid -2.25 -2) (end 0.75 1)",
    "gr_arc (start -5.25 1) (mid -2.25 4) (end 0.75 1)");
  assert.deepEqual(pair.bounds,[-5.25,-2,.75,4]);
  assert.ok(pair.outline[1]![1]<1 && pair.outline.at(-1)![1]>1);
  const major=await contour("gr_arc (start 5 0) (mid -5 0) (end 0 -5)",
    "gr_line (start 5 0) (end 0 -5)");
  assert.deepEqual(major.bounds,[-5,-5,5,5]);
  assert.ok(major.outline[1]![1]>0);
  assert.deepEqual((await contour(circle)).bounds,[25,27,35,37]);
});

test("closed mixed cutout and polygon with repeated closing point", async ()=>{
  const scene=await contour("gr_line (start 20 25) (end 30 25)",rect,
    "gr_arc (start 20 25) (mid 25 30) (end 30 25)",
    "gr_poly (pts (xy 40 25) (xy 45 30) (xy 40 35) (xy 40 25))");
  assert.equal(scene.cutouts.length,2);
  assert.ok(scene.cutouts.some(loop=>loop.length===3));
  assert.ok(scene.cutouts.some(loop=>loop.some(([x,y])=>x===25 && y===30)));
});

test("reject ambiguous, unsupported and oversized contours explicitly",async ()=>{
  await assert.rejects(contour(rect,"gr_circle (center 60 32) (end 61 32)"),/Multiple outer/);
  await assert.rejects(contour(rect,circle,"gr_circle (center 36 40) (end 39 44)"),/touching/);
  await assert.rejects(contour(rect,circle,"gr_circle (center 30 32) (end 31 32)"),/Nested/);
  await assert.rejects(contour(rect,"gr_circle (center 45 32) (end 50 32)"),/touching/);
  await assert.rejects(contour("gr_poly (pts (xy 0 0) (xy 5 5) (xy 5 0) (xy 0 4))"),/Intersecting/);
  await assert.rejects(contour("gr_arc (start 0 0) (mid 1 1) (end 2 2)"),/Degenerate/);
  await assert.rejects(contour("gr_arc (start 0 0) (end 2 2)"),/Invalid outline/);
  await assert.rejects(contour("gr_arc (start 0 0) (mid 1 0) (end 2 2)"),/Open/);
  await assert.rejects(contour("gr_curve (pts (xy 0 0))"),/Unsupported board outline · gr_curve/);
  await assert.rejects(contour("gr_circle (center 0 0) (end 50000 0)"),/vertex limit/);
  await assert.rejects(contour(...Array(150).fill(circle)),/vertex limit/);
});

test("decimal outline degeneracy and contact use exact nanometres", async ()=>{
  const line="gr_poly (pts (xy 3.2 9.6) (xy 6.4 19.2) (xy 9.6 28.8))";
  const outer="gr_poly (pts (xy 3.2 9.6) (xy 9.6 28.8) (xy 96 0))";
  const inner=(x:string)=>`gr_poly (pts (xy ${x} 19.2) (xy 32 16) (xy 32 19.2))`;
  await assert.rejects(contour(line),/Degenerate/);
  await assert.rejects(contour(outer,inner("6.4")),/touching/);
  await assert.rejects(contour(outer,inner("6.399999")),/Intersecting/);
  assert.equal((await contour(outer,inner("6.400001"))).cutouts.length,1);
});

test("tiny circles and semicircles respect the 15 degree step across the acos boundary", async ()=>{
  for (const radius of [.004,.004999,.005,.005001]) {
    for (const edges of [
      [`gr_circle (center 0 0) (end ${radius} 0)`],
      [`gr_arc (start ${radius} 0) (mid 0 ${radius}) (end -${radius} 0)`,
        `gr_line (start -${radius} 0) (end ${radius} 0)`]
    ]) {
      const {outline}=await contour(...edges);
      assert.ok(outline.length>=(edges.length===1?24:13));
      const arc=edges.length===1?[...outline,outline[0]!]:outline;
      for (let i=1;i<arc.length;i++) {
        const [x,y]=arc[i-1]!, [u,v]=arc[i]!;
        assert.ok(Math.hypot(x-u,y-v)<=2*radius*Math.sin(Math.PI/24)+1e-12);
      }
    }
  }
});

const panel = (inside:string) => `(kicad_pcb (version 20240108) (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (2 "In2.Cu" signal) (31 "B.Cu" signal)
    (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))
  (net 0 "") (net 4 "A")
  (gr_poly (pts (xy 0 0) (xy 24 0) (xy 24 16) (xy 0 16)) (layer "Edge.Cuts"))
  (gr_rect (start 1 1) (end 2 2) (layer "Edge.Cuts")) ${inside})`;

test("only omitted root polygons contribute artwork notices, preserving contours, line silk and stored fills",async()=>{
  const silk = '(gr_line (start 3 3) (end 9 3) (stroke (width 0.2) (type solid)) (layer "B.SilkS"))';
  const fill = '(zone (net 4) (layer "F.Cu") (filled_polygon (layer "F.Cu") (pts (xy 4 5) (xy 5 7) (xy 8 5))))';
  const plain = await read(panel(silk+fill));
  assert.deepEqual(plain.warnings,["Stored zone fills only · freshness unknown"]);
  assert.equal(plain.cutouts.length,1);
  assert.equal(plain.silk[0]?.side,-1);
  for (const layers of [["F.Mask"],["B.SilkS"],["B.Cu","F.Cu","In1.Cu","F.Mask","B.Mask","F.SilkS","B.SilkS"]]) {
    const art = layers.map(layer=>`(gr_poly (pts (xy 6 5) (xy 7 6) (xy 6 7)) (fill solid) (layer "${layer}"))`).join("");
    const scene = await read(panel(silk+fill+art.repeat(3)));
    const missing = layers.filter(l=>!l.endsWith(".SilkS"));
    assert.deepEqual(scene.warnings,[...plain.warnings,...(missing.length?["Board polygons omitted · "+missing.join(", ")]:[])]);
    assert.equal(scene.silkPolygons.length,3*(layers.length-missing.length));
    assert.notEqual(scene.zones[0]!.origin.hash,plain.zones[0]!.origin.hash);
    assert.deepEqual(scene.zones[0]!.fills,plain.zones[0]!.fills);
    for (const field of ["outline","cutouts","silk","pads","traces"] as const)
      assert.deepEqual(scene[field],plain[field]);
  }
});

const land = '(pad "8" thru_hole circle (at 0 0) (size 5 5) (drill 2.4) (layers "*.Cu" "*.Mask"))';
const exclusions = "(attr exclude_from_pos_files exclude_from_bom)";
const anchor = panel(`(footprint "Lab:Contact" (layer "B.Cu") (at 12 8)
  (property "Reference" "J7") ${exclusions} ${land})`);

test("bare plated hole keeps its annulus, mask and bore on both sides",async()=>{
  const scene = await read(anchor);
  assert.deepEqual(scene.models,[]);
  assert.deepEqual(scene.warnings,[]);
  assert.deepEqual(scene.holes,[[12,8,2.4,2.4,0]]);
  assert.deepEqual(scene.pads,[1,-1].map(side=>({shape:"circle",net:"",side,open:true,size:[12,8,5,5,0]})));
  const npth = await read(anchor.replace("thru_hole","np_thru_hole").replace(exclusions,""));
  assert.equal(npth.models.length,0);
  assert.equal(npth.pads.length,0);
  assert.deepEqual(npth.holes,scene.holes);
});

test("ordinary or ambiguous footprints still need a body, regardless of reference or footprint name",async()=>{
  for (const [before,after] of [
    [exclusions,""],[exclusions,"(attr exclude_from_pos_files)"],[exclusions,"(attr exclude_from_bom)"],
    ["(size 5 5)",'(size 5 5) (net 4 "A")'],["(at 0 0)","(at 0 0.1)"],
    ["(drill 2.4)","(drill 2.4 (offset 0.1 0))"],[land,land+land.replace("0 0","6 0")],
    [land,'(pad "8" smd circle (at 0 0) (size 5 5) (layers "B.Cu"))'],
    ["(drill 2.4)",""],["drill 2.4","drill 5"],["drill 2.4","drill oval 1 2"],
    ["*.Cu","B.Cu"],["circle","oval"],["size 5 5","size 5 4"],
  ] as const) {
    const scene = await read(anchor.replace(before,after).replace("J7","H1").replace("Lab:Contact","Lab:Mount"));
    assert.deepEqual(scene.models.map(m=>m.fallback),[true],before+" → "+after);
    assert.deepEqual(scene.warnings,["Missing models · amber placeholders"]);
  }
});

test("explicit, missing and hidden models take precedence over plated hole inference",async()=>{
  const source = anchor.replace(land,land+' (model "bushing.step")');
  assert.deepEqual((await read(source)).models.map(m=>m.fallback),[true]);
  const supplied = await read(source,new Map([["bushing.step",[{min:[0,0,0],max:[1,2,3]}]]]));
  assert.deepEqual(supplied.models.map(m=>m.fallback),[false]);
  const hidden = await read(source.replace('"bushing.step"','"bushing.step" (hide yes)'));
  assert.deepEqual(hidden.models,[]);
  assert.deepEqual(hidden.warnings,[]);
});

test("a rear solid triangle coexists with the rear line and unsupported strokes stay disclosed",async()=>{
  const shapes = '(gr_line (start 1 1)(end 9 1)(stroke(width 0.2)(type solid))(layer "B.SilkS"))' +
    '(gr_poly (pts (xy 2 3)(xy 7 3)(xy 4 6))(fill solid)(layer "B.SilkS"))';
  const scene = await read(panel(shapes));
  assert.equal(scene.silk[0]?.side,-1);
  assert.deepEqual(scene.silkPolygons,[{side:-1,width:0,solid:true,points:[[2,3],[7,3],[4,6]]}]);
  assert.deepEqual(scene.warnings,[]);
  const dashed = await read(panel(shapes.replace("(type solid)","(type dash)")));
  assert.deepEqual(dashed.silk,[]);
  assert.deepEqual(dashed.silkPolygons,scene.silkPolygons);
  assert.deepEqual(dashed.warnings,["Silk lines omitted · B.SilkS"]);
  const skipped = await read(panel(shapes.replace("(fill solid)","(fill hatch)")));
  assert.deepEqual(skipped.warnings,["Board polygons omitted · B.SilkS"]);
});
