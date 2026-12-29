import { mmToNm } from "../contracts/index.ts";
import { children, need, one, optional, value, type Form } from "../kicad/sexpr.ts";

type XY = [number, number];
const same = (a:XY,b:XY) => a[0]===b[0] && a[1]===b[1];
const turn = 2*Math.PI;
const vertexLimit = 4096;
const nmPerMm = 1e6;
const error = .01*nmPerMm; // maximum chord sagitta in nm
const mm = ([x,y]:XY):XY => [x/nmPerMm,y/nmPerMm];

function point(node:Form):XY {
  if (node.items.length!==2) throw Error("Invalid outline coordinate");
  return [mmToNm(value(node)),mmToNm(value(node,1))];
}

// Keep native integer nm exact. Use a finer binary grid for predicates on
// sampled vertices only, without snapping the points sent to the renderer.
const scale=2**20;
type Vertex={x:bigint;y:bigint;point:XY};
function vertex(point:XY):Vertex {
  return {x:BigInt(Math.round(point[0]*scale)),y:BigInt(Math.round(point[1]*scale)),point};
}
function cross({x,y}:Vertex,{x:u,y:v}:Vertex,{x:a,y:b}:Vertex) {
  return (u-x)*(b-y)-(v-y)*(a-x);
}

// Keep source endpoints, the through point and all axis extrema exact. Work in
// the stored Y-down frame, where increasing angles turn clockwise on screen.
function curve(start:XY,end:XY,centre:XY,direction:number) {
  const [x,y]=centre;
  const radius=Math.hypot(start[0]-x,start[1]-y);
  if (!radius || radius>1e6*nmPerMm || !Number.isFinite(radius)) throw Error("Invalid or oversized outline radius");
  const angle=([u,v]:XY)=>Math.atan2(v-y,u-x);
  const from=angle(start);
  const distance=(a:number)=>(direction*(a-from)+turn)%turn;
  const sweep=same(start,end)?turn:distance(angle(end));
  if (!sweep) throw Error("Degenerate outline arc");
  const axes:XY[]=[[x+radius,y],[x,y+radius],[x-radius,y],[x,y-radius]];
  const stops=axes.map((p,i)=>({p,d:distance(i*Math.PI/2)}))
    .filter(({d})=>d>1e-12 && d<sweep-1e-12).sort((a,b)=>a.d-b.d);
  const step=Math.min(Math.PI/12,2*Math.acos(Math.max(-1,1-error/radius)));
  const points=[start];
  let previous=0;
  for (const {p,d} of [...stops,{p:end,d:sweep}]) {
    const count=Math.ceil((d-previous)/step);
    if (points.length+count>vertexLimit+1) throw Error("Outline vertex limit exceeded");
    for (let i=1;i<count;i++) {
      const a=from+direction*(previous+(d-previous)*i/count);
      points.push([x+radius*Math.cos(a),y+radius*Math.sin(a)]);
    }
    points.push(p);
    previous=d;
  }
  return points;
}

function arc(a:XY,m:XY,b:XY) {
  const [x,y]=a;
  const u=m[0]-x, v=m[1]-y, w=b[0]-x, h=b[1]-y;
  const det=Number(cross(vertex(a),vertex(m),vertex(b)))/(scale*scale);
  if (Math.abs(det)<=1e-12*Math.hypot(u,v)*Math.hypot(w,h)) throw Error("Degenerate outline arc");
  const r=u*u+v*v, s=w*w+h*h;
  const centre:XY=[x+(r*h-s*v)/(2*det),y+(s*u-r*w)/(2*det)];
  const sign=Math.sign(det);
  return curve(a,m,centre,sign).concat(curve(m,b,centre,sign).slice(1));
}

function inside(p:Vertex,loop:Vertex[]) {
  let result=false;
  let a=loop.at(-1)!;
  for (const b of loop) {
    if ((b.y>p.y)!==(a.y>p.y) && (cross(a,b,p)>0n)===(b.y>a.y)) result=!result;
    a=b;
  }
  return result;
}

function distanceToSegment(p:XY,a:XY,b:XY) {
  const x=b[0]-a[0], y=b[1]-a[1], u=p[0]-a[0], v=p[1]-a[1];
  const t=Math.max(0,Math.min(1,(u*x+v*y)/(x*x+y*y)));
  return Math.hypot(u-t*x,v-t*y);
}

function classify(contours:XY[][],curved:boolean) {
  const loops=contours.map(loop=>loop.map(vertex));
  const segments:{a:Vertex;b:Vertex;loop:Vertex[];index:number}[]=[];
  for (const loop of loops) {
    if (loop.length<3) throw Error("Degenerate board outline");
    let area=0n;
    loop.forEach((a,index)=>{
      const b=loop[(index+1)%loop.length]!, p=loop.at(index-1)!;
      if ((a.x===b.x && a.y===b.y) ||
          (!cross(p,a,b) && (a.x-p.x)*(b.x-a.x)+(a.y-p.y)*(b.y-a.y)<0n))
        throw Error("Degenerate board outline");
      area+=cross(loop[0]!,a,b);
      segments.push({a,b,loop,index});
    });
    if (!area) throw Error("Degenerate board outline");
  }
  // Bound pairwise intersection checks by the global vertex budget.
  for (let i=0;i<segments.length;i++) {
    const {a,b,loop,index}=segments[i]!;
    const [x,y]=a.point, [u,v]=b.point;
    for (let j=i+1;j<segments.length;j++) {
      const {a:c,b:d,loop:other,index:k}=segments[j]!;
      if (other===loop && (k===index+1 || k-index===loop.length-1)) continue;
      // Chords can hide a tangency between rings. Account for their
      // combined sagitta and predicate rounding on sampled contours.
      const gap=curved ? (loop===other?0:2*error)+2/scale : 0;
      const [l,m]=c.point, [r,s]=d.point;
      if (Math.max(x,u)+gap<Math.min(l,r) || Math.max(l,r)+gap<Math.min(x,u) ||
          Math.max(y,v)+gap<Math.min(m,s) || Math.max(m,s)+gap<Math.min(y,v)) continue;
      if (cross(a,b,c)*cross(a,b,d)<=0n && cross(c,d,a)*cross(c,d,b)<=0n)
        throw Error("Intersecting or touching board outline");
      if (gap && Math.min(distanceToSegment(a.point,c.point,d.point),distanceToSegment(b.point,c.point,d.point),
        distanceToSegment(c.point,a.point,b.point),distanceToSegment(d.point,a.point,b.point))<=gap)
        throw Error("Ambiguous or touching outline loops");
    }
  }
  const outer:XY[][]=[], cutouts:XY[][]=[];
  for (const loop of loops) {
    const parents=loops.filter(other=>loop!==other && inside(loop[0]!,other));
    if (parents.length>1) throw Error("Nested outline islands unsupported");
    (parents.length?cutouts:outer).push(loop.map(v=>mm(v.point)));
  }
  if (outer.length!==1) throw Error("Multiple outer outline loops unsupported");
  return {outline:outer[0]!,cutouts};
}

export function contours(root:Form) {
  const loops:XY[][]=[];
  const neighbours=new Map<string,XY[][]>();
  const unused=new Set<XY[]>();
  let count=0, curved=false;
  for (const edge of children(root)) {
    if (optional(edge,"layer")!=="Edge.Cuts") continue;
    const kind=edge.tag;
    const circle=kind==="gr_circle", polygon=kind==="gr_poly";
    const keys=polygon?["pts"]:circle?["center","end"]:kind==="gr_arc"?["start","mid","end"]:["start","end"];
    if (!["gr_rect","gr_line","gr_arc","gr_circle","gr_poly"].includes(kind))
      throw Error("Unsupported board outline · "+kind);
    if (["start","mid","end","center","pts","angle"].some(k=>!!one(edge,k)!==keys.includes(k)))
      throw Error("Invalid outline fields · "+kind);
    let points:XY[];
    if (polygon) {
      points=children(need(edge,"pts"),"xy").map(point);
      if (points.length>1 && same(points[0]!,points.at(-1)!)) points.pop();
    } else {
      const a=point(need(edge,keys[0]!)), b=point(need(edge,"end"));
      if (same(a,b)) throw Error("Degenerate board outline");
      if (kind==="gr_arc") points=arc(a,point(need(edge,"mid")),b);
      else if (circle) points=curve(b,b,a,1).slice(0,-1);
      else if (kind==="gr_rect") points=[a,[b[0],a[1]],b,[a[0],b[1]]];
      else points=[a,b];
    }
    curved ||= circle || kind==="gr_arc";
    const segment=kind==="gr_line" || kind==="gr_arc";
    count+=points.length-(segment?1:0);
    if (count>vertexLimit) throw Error("Outline vertex limit exceeded");
    if (!segment) {
      if (points.length<3) throw Error("Degenerate board outline");
      loops.push(points);
      continue;
    }
    unused.add(points);
    for (const end of [points[0]!,points.at(-1)!]) {
      const list=neighbours.get(String(end))??[];
      list.push(points);
      neighbours.set(String(end),list);
    }
  }
  if (!loops.length && !unused.size) throw Error("Missing board outline");
  if ([...neighbours.values()].some(n=>n.length!==2)) throw Error("Open or branching outline");
  // Follow edges by identity. Two distinct arcs may share both endpoints.
  for (const first of unused) {
    const loop:XY[]=[];
    let edge=first;
    let next=first[0]!;
    do {
      unused.delete(edge);
      if (!same(edge[0]!,next)) edge.reverse();
      loop.push(...edge.slice(0,-1));
      next=edge.at(-1)!;
      if (same(next,loop[0]!)) break;
      edge=neighbours.get(String(next))!.find(e=>unused.has(e))!;
      if (!edge) throw Error("Ambiguous board outline");
    } while (true);
    loops.push(loop);
  }
  return {...classify(loops,curved),curved};
}
