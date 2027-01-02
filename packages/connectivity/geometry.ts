import type { Board } from "../kicad/index.ts";

type XY = { x: number; y: number };
type Edge = readonly [XY, XY];
type Bounds = { left: number; top: number; right: number; bottom: number };

// Half-nm grid keeps odd widths exact. Limit coordinates before subtraction,
// then use wide products for orientation, intersection and squared distance.
function point(x: number, y: number): XY {
  if (![x,y].every(n => Number.isSafeInteger(n) && Math.abs(n) <= 2**49))
    throw RangeError("Outside copper inspection range");
  return { x, y };
}
const twice = (p: XY) => point(2*p.x,2*p.y);
const same = (a: XY, b: XY) => a.x === b.x && a.y === b.y;
export const overlapping = (a: Bounds, b: Bounds) =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
export function bounds(points: XY[], r: number) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left,p.x-r); top = Math.min(top,p.y-r);
    right = Math.max(right,p.x+r); bottom = Math.max(bottom,p.y+r);
  }
  return { left, top, right, bottom };
}
function shape(points: XY[], radius: number, closed: boolean) {
  if (!Number.isSafeInteger(radius) || radius < 0 || radius > 2**49)
    throw RangeError("Invalid copper radius");
  const edges: Edge[] = [];
  const unique = new Map<string,Edge>();
  for (let i=0; i<points.length; i++) {
    const a = points[i]!, b = points[(i+1)%points.length]!;
    if (!closed) {
      if (i+1 < points.length || points.length === 1) edges.push([a,b]);
    } else if (!same(a,b)) {
      // KiCad stores holes as rings connected by a retraced, zero-width seam.
      const key = [a.x+","+a.y,b.x+","+b.y].sort().join(":");
      if (!unique.delete(key)) unique.set(key,[a,b]);
    }
  }
  if (closed) {
    if (unique.size < 3) throw Error("Degenerate copper polygon");
    for (const edge of unique.values()) edges.push(edge);
  }
  return { points, radius, closed, edges, ...bounds(points,radius) };
}
export type Shape = ReturnType<typeof shape>;
export const fill = (points: XY[]) => shape(points.map(twice),0,true);
export const disk = (at: XY, diameter: number) => shape([twice(at)],diameter,false);

export function rounded(at: XY, width: number, height: number, angle: number, diameter: number,
                        offset?: XY | null) {
  const radians = angle * Math.PI / 180_000_000;
  const c = Math.cos(radians), s = Math.sin(radians);
  function corner(x: number,y: number) {
    x += 2*(offset?.x ?? 0); y += 2*(offset?.y ?? 0);
    return point(at.x*2 + Math.round(x*c-y*s),at.y*2 + Math.round(x*s+y*c));
  }
  const w = width-diameter, h = height-diameter;
  if (w < 0 || h < 0) throw Error("Invalid pad radius");
  if (!w && !h) return shape([corner(0,0)],diameter,false);
  if (!w || !h) return shape([corner(-w,-h),corner(w,h)],diameter,false);
  return shape([corner(-w,-h),corner(w,-h),corner(w,h),corner(-w,h)],diameter,true);
}

export function trace(t: Board["traces"][number]) {
  const { start:a, mid:b, end:c, width } = t;
  if (!b) return { shape: shape([twice(a),twice(c)],width,false),
    length: Math.hypot(c.x-a.x,c.y-a.y) };
  const x = b.x-a.x, y = b.y-a.y, u = c.x-a.x, v = c.y-a.y;
  const det = 2*Number(cross(a,b,c));
  if (!det) throw Error("Degenerate copper arc");
  const ox = ((x*x+y*y)*v-(u*u+v*v)*y)/det;
  const oy = ((u*u+v*v)*x-(x*x+y*y)*u)/det;
  const r = Math.hypot(ox,oy);
  const tau = 2*Math.PI, start = Math.atan2(-oy,-ox), end = Math.atan2(v-oy,u-ox);
  const sweep = det > 0 ? (end-start+tau)%tau : -((start-end+tau)%tau);
  const step = 2*Math.acos(1-Math.min(1000,width/8,r/8)/r);
  const count = Math.ceil(Math.abs(sweep)/step);
  if (!(count>=1 && count<=4096)) throw Error("Arc outside inspection limits");
  const points = [twice(a)];
  for (let i=1;i<count;i++) {
    const angle = start + sweep*i/count;
    points.push(point(2*a.x+Math.round(2*(ox+r*Math.cos(angle))),
      2*a.y+Math.round(2*(oy+r*Math.sin(angle)))));
  }
  points.push(twice(c));
  return { shape: shape(points,width,false), length:r*Math.abs(sweep) };
}

const sq = (x: number) => BigInt(x)**2n;
const cross = (a: XY,b: XY,p: XY) =>
  BigInt(b.x-a.x)*BigInt(p.y-a.y)-BigInt(b.y-a.y)*BigInt(p.x-a.x);

function near(p: XY,[a,b]: Edge,r: number,strict = false) {
  if (r < 0) return false;
  const len = sq(b.x-a.x)+sq(b.y-a.y);
  const proj = BigInt(p.x-a.x)*BigInt(b.x-a.x)+BigInt(p.y-a.y)*BigInt(b.y-a.y);
  const delta = proj<=0n ? sq(p.x-a.x)+sq(p.y-a.y)-sq(r)
    : proj>=len ? sq(p.x-b.x)+sq(p.y-b.y)-sq(r) : cross(a,b,p)**2n-sq(r)*len;
  return strict ? delta<0n : delta<=0n;
}

export function inside(p: XY, s: Shape) {
  if (!s.closed) return false;
  let odd = false;
  for (const [a,b] of s.edges)
    if ((a.y>p.y)!==(b.y>p.y) && (cross(a,b,p)>0n)===(b.y>a.y)) odd = !odd;
  return odd;
}

// Without a gap, touching counts. With a gap in nm, the shapes have to be
// strictly closer than that. Both comparisons are exact.
export function intersects(a: Shape,b: Shape,gap = 0) {
  const g = 2*gap, strict = gap>0;
  if (!overlapping(g ? { left:a.left-g, top:a.top-g, right:a.right+g, bottom:a.bottom+g } : a,b)) return false;
  if (inside(a.edges[0]![0],b) || inside(b.edges[0]![0],a)) return true;
  const r = a.radius+b.radius+g;
  for (const ab of a.edges) {
    const [p,q] = ab, box = bounds([p,q],r);
    for (const cd of b.edges) {
      const [s,t] = cd;
      if (Math.max(s.x,t.x)<box.left || Math.min(s.x,t.x)>box.right ||
          Math.max(s.y,t.y)<box.top || Math.min(s.y,t.y)>box.bottom) continue;
      if (near(p,cd,r,strict) || near(q,cd,r,strict) || near(s,ab,r,strict) || near(t,ab,r,strict) ||
          (cross(p,q,s)*cross(p,q,t)<0n && cross(s,t,p)*cross(s,t,q)<0n)) return true;
    }
  }
  return false;
}

type Surface = { shape: Shape; bore?: Shape | undefined };
export function inBore(s: Shape, hole?: Shape) {
  return hole && s.points.every(p => near(p,hole.edges[0]!,hole.radius-s.radius,true));
}
export function contact(a: Surface,b: Surface) {
  return intersects(a.shape,b.shape) && !inBore(a.shape,b.bore) && !inBore(b.shape,a.bore);
}

// The inside of a convex pad eroded by a drill radius is convex too.
// Testing both slot endpoints is sufficient to bound the entire cutout.
export function enclosed(s: Shape, bore: Shape) {
  const gap = s.radius-bore.radius;
  return bore.points.every(p=>gap>0
    ? inside(p,s) || s.edges.some(e=>near(p,e,gap,true))
    : inside(p,s) && !s.edges.some(e=>near(p,e,-gap)));
}
