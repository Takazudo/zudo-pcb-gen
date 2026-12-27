import { mmToNm, projectId, request, type Point } from "../contracts/index.ts";
import { importProject, type Board, type Form } from "../kicad/index.ts";
import { children, need, one, optional, value } from "../kicad/sexpr.ts";

type XY = [number,number];
export type XYZ = [number,number,number];
type Side = 1 | -1;
type Aperture = [x:number,y:number,w:number,h:number,angle:number];
type Box = { min: XYZ; max: XYZ };
export type Manifest = ReadonlyMap<string, readonly Box[]>;
export type Scene = Awaited<ReturnType<typeof readScene>>;
const mm = (nm:number) => nm / 1e6;
const xy = (p:Point<"board">):XY => [mm(p.x),mm(p.y)];
const same = (a:XY,b:XY) => a[0]===b[0] && a[1]===b[1];

function perimeter(edges:Board["outlines"]) {
  const first = edges[0];
  if (!first) throw Error("Missing board outline");
  const [a,b] = first.points.map(xy);
  if (first.kind==="gr_rect" && edges.length===1 && a && b)
    return [a,[b[0],a[1]] as XY,b,[a[0],b[1]] as XY];
  if (first.kind==="gr_poly" && edges.length===1) return first.points.map(xy);
  const neighbours = new Map<string,XY[]>();
  function link(a:XY,b:XY) {
    const list = neighbours.get(String(a)) ?? [];
    list.push(b);
    neighbours.set(String(a),list);
  }
  for (const edge of edges) {
    const [start,end] = edge.points.map(xy);
    if (edge.kind!=="gr_line" || !start || !end) throw Error("Unsupported board outline");
    link(start,end);
    link(end,start);
  }
  if (!a || !b || [...neighbours.values()].some(n=>n.length!==2)) throw Error("Open or branching outline");
  const result = [a];
  let next = b;
  while (!same(next,a) && result.length<=edges.length) {
    const previous = result.at(-1)!;
    result.push(next);
    const candidate = neighbours.get(String(next))!.find(p=>!same(p,previous));
    if (!candidate) throw Error("Degenerate outline");
    next = candidate;
  }
  if (result.length!==edges.length) throw Error("Multiple outline loops unsupported");
  return result;
}

function triple(node:Form,key:string,defaults:XYZ):XYZ {
  const group = one(node,key);
  if (!group) return defaults;
  const xyz = need(group,"xyz");
  const result:XYZ = [Number(value(xyz)),Number(value(xyz,1)),Number(value(xyz,2))];
  if (!result.every(Number.isFinite)) throw Error("Invalid model transform");
  return result;
}
function rotate(a:number,b:number,degrees:number):XY {
  const r = degrees*Math.PI/180;
  const c = Math.cos(r), s = Math.sin(r);
  return [a*c-b*s,a*s+b*c];
}

function body(box:Box,fp:Board["footprints"][number],model:Form|undefined,thickness:number) {
  const side:Side = fp.layer==="B.Cu"?-1:1;
  const offset = model ? triple(model,"offset",[0,0,0]) : [0,0,0] as XYZ;
  const scale = model ? triple(model,"scale",[1,1,1]) : [1,1,1] as XYZ;
  const angles = model ? triple(model,"rotate",[0,0,0]) : [0,0,0] as XYZ;
  const vertices = [0,1,3,2,4,5,7,6].map((bits):XYZ=>{
    let x = (bits&1?box.max:box.min)[0]*scale[0];
    let y = (bits&2?box.max:box.min)[1]*scale[1];
    let z = (bits&4?box.max:box.min)[2]*scale[2];
    [y,z] = rotate(y,z,-angles[0]);
    [z,x] = rotate(z,x,-angles[1]);
    [x,y] = rotate(x,y,-angles[2]);
    // Model Y is up. Turn over about local X before applying board rotation.
    [x,y] = rotate(x+offset[0],-side*(y+offset[1]),mm(fp.angle));
    return [mm(fp.anchor.x)+x,mm(fp.anchor.y)+y,(side===1?thickness:0)+side*(z+offset[2])];
  });
  if (!vertices.flat().every(Number.isFinite)) throw Error("Invalid model envelope");
  return {ref:fp.ref, anchor:xy(fp.anchor), side, vertices, fallback:!model};
}

export async function readScene(bytes:Uint8Array, manifest:Manifest=new Map()) {
  const parsed = await importProject(request(projectId("scene"),0,0),"board",new Map([["board.kicad_pcb",bytes]]));
  if (!parsed.ok) throw Error("Invalid or unsupported KiCad board");
  const {board,documents} = parsed.snapshot.data;
  if (!board) throw Error("Missing board");
  const root = documents.get("board.kicad_pcb")!.root;
  const footprints = children(root,"footprint");
  for (const fp of footprints) {
    if (children(fp).some(item=>optional(item,"layer")==="Edge.Cuts"))
      throw Error("Unsupported footprint Edge.Cuts · cannot display this outline");
  }
  const outline = perimeter(board.outlines);
  const bounds: [number,number,number,number] = [Infinity,Infinity,-Infinity,-Infinity];
  for (const [x,y] of outline) {
    bounds[0]=Math.min(bounds[0],x);
    bounds[1]=Math.min(bounds[1],y);
    bounds[2]=Math.max(bounds[2],x);
    bounds[3]=Math.max(bounds[3],y);
  }
  if (outline.length<3 || bounds[0]>=bounds[2] || bounds[1]>=bounds[3]) throw Error("Degenerate board outline");
  const area = outline.reduce((sum,[x,y],i)=>{
    const [u,v] = outline.at(i-1)!;
    return sum + (x-bounds[0])*(v-bounds[1]) - (y-bounds[1])*(u-bounds[0]);
  },0);
  if (!area) throw Error("Degenerate board outline");
  const thickness = board.thickness ? mm(board.thickness) : 1.6;
  const holes:Aperture[] = [];
  const pads:{shape:string; size:Aperture; side:Side; net:string; open:boolean}[] = [];
  const models:ReturnType<typeof body>[] = [];
  const warnings = new Set<string>();
  if (!board.thickness) warnings.add("Thickness assumed");
  if (board.traces.some(t=>t.mid)) warnings.add("Arcs shown as chords");
  if (board.zones.some(zone=>!zone.keepout)) warnings.add("Stored zone fills only · freshness unknown");
  const sides = [1,-1] as const;
  board.footprints.forEach((fp,index)=>{
    const sources = children(footprints[index]!,"model").filter(n=>{
      const hide = one(n,"hide");
      if (!hide) return true;
      if (hide.items.length===0) return false;
      if (hide.items.length!==1 || !["yes","no"].includes(value(hide))) throw Error("Invalid model visibility");
      return value(hide)==="no";
    });
    const add = (source?:Form)=>{
      const boxes = source && manifest.get(value(source));
      if (boxes?.length) {
        for (const box of boxes) models.push(body(box,fp,source,thickness));
      } else {
        models.push(body({min:[-.6,-.4,0],max:[.6,.4,.6]},fp,undefined,thickness));
        warnings.add("Missing models · amber placeholders");
      }
    };
    if (sources.length) sources.forEach(add);
    else if (!fp.models.length && fp.pads.some(p=>p.type!=="np_thru_hole")) add();
    for (const p of fp.pads) {
      if (!["circle","oval","rect","roundrect"].includes(p.shape)) warnings.add("Complex pads simplified");
      const angle = mm(p.angle);
      const [x,y] = xy(p.centre);
      if (p.drill) holes.push([x,y,mm(p.drill.width),mm(p.drill.height),angle]);
      if (p.type==="np_thru_hole") continue;
      const shift = p.drill?.offset;
      const [dx,dy] = shift ? rotate(mm(shift.x),mm(shift.y),angle) : [0,0];
      for (const side of sides) {
        const on = (layer:string)=>p.layers.includes("*."+layer)||p.layers.includes((side===1?"F.":"B.")+layer);
        if (!on("Cu")) continue;
        pads.push({side,net:p.net,shape:p.shape,open:on("Mask"),size:[x+dx,y+dy,mm(p.width),mm(p.height),angle]});
      }
    }
  });
  for (const via of board.vias) {
    if (via.type!=="through") {warnings.add("Blind or buried vias omitted");continue;}
    if (via.drill) holes.push([...xy(via.centre),mm(via.drill.width),mm(via.drill.height),0]);
    for (const side of sides) pads.push({side,net:via.net,shape:"circle",open:false,
      size:[...xy(via.centre),mm(via.diameter),mm(via.diameter),0]});
  }
  const silk = children(root,"gr_line").flatMap(n=>{
    const layer = optional(n,"layer");
    if (layer!=="F.SilkS" && layer!=="B.SilkS") return [];
    try {
      const end = (key:string):XY=>{
        const p = need(n,key);
        if (p.items.length!==2) throw Error("Invalid endpoint");
        return [mm(mmToNm(value(p))),mm(mmToNm(value(p,1)))];
      };
      const width = need(one(n,"stroke")??n,"width");
      const size = mm(mmToNm(value(width)));
      if (width.items.length!==1 || size<=0) throw Error("Invalid width");
      return [{side:layer==="F.SilkS"?1:-1,start:end("start"),end:end("end"),width:size}];
    } catch {
      throw Error("Invalid silk line · check endpoints and positive stroke width");
    }
  });
  return {outline,bounds,thickness,holes,pads,models,silk,traces:board.traces,zones:board.zones,warnings:[...warnings]};
}
