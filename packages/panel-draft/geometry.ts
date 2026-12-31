import type { Microdegrees, Nm } from "../contracts/units.ts";
import { check, unique } from "../project/check.ts";

export type XY = readonly [Nm, Nm];
export type Rectangle = Readonly<{ start: XY; end: XY }>;
export type Slot = Readonly<{ kind: "slot"; size: XY; angle: Microdegrees }>;
export type Hole = Readonly<{ id: string; center: XY }> &
  (Readonly<{ kind: "round"; diameter: Nm }> | Slot);

// Direction index in clockwise quarter turns from +X. Keep the sign even
// though turning a capsule by 180 degrees gives the same physical opening.
export function majorDirection(slot: Slot) {
  return ((slot.size[0] > slot.size[1] ? 0 : 1) + slot.angle / 90_000_000) % 4;
}

export function containHole({ start, end }: Rectangle, hole: Hole) {
  let width: Nm, height: Nm;
  if (hole.kind === "round") width = height = hole.diameter;
  else {
    [width, height] = hole.size;
    if (hole.angle % 180_000_000) [width, height] = [height, width];
  }
  // Compare doubled distances so an odd nm diameter never loses half a nm.
  for (const axis of [0, 1] as const) {
    const center = BigInt(hole.center[axis]);
    const size = BigInt(axis === 0 ? width : height);
    check(2n * (center - BigInt(start[axis])) >= size &&
      2n * (BigInt(end[axis]) - center) >= size, "Hole outside outline: " + hole.id);
  }
}

export function normalizeRing(points: XY[], { start, end }: Rectangle) {
  const first = points[0]!, last = points.at(-1)!;
  if (first[0] === last[0] && first[1] === last[1]) points.pop();
  check(points.length >= 3 && points.length <= 64, "Expected 3–64 polygon vertices");
  unique(points.map(p => p.join(",")), "polygon vertex");
  for (const [x, y] of points) {
    check(x >= start[0] && x <= end[0] && y >= start[1] && y <= end[1], "Vertex outside outline");
  }
  return points;
}

type Vertex = { x: bigint; y: bigint };
function cross(a: Vertex, b: Vertex, c: Vertex) {
  return (b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x);
}

function between(n: bigint, a: bigint, b: bigint) {
  return a <= n && n <= b || b <= n && n <= a;
}

function onSegment(a: Vertex, b: Vertex, p: Vertex) {
  return between(p.x, a.x, b.x) && between(p.y, a.y, b.y);
}

function intersects(a: Vertex, b: Vertex, c: Vertex, d: Vertex) {
  const u = cross(a,b,c), v = cross(a,b,d), w = cross(c,d,a), z = cross(c,d,b);
  return (u === 0n && onSegment(a,b,c)) || (v === 0n && onSegment(a,b,d)) ||
    (w === 0n && onSegment(c,d,a)) || (z === 0n && onSegment(c,d,b)) ||
    (u*v < 0n && w*z < 0n);
}

// Only called after checking the aggregate vertex count and uniqueness.
export function checkSimple(points: readonly XY[]) {
  const ring = points.map(([x,y]) => ({ x: BigInt(x), y: BigInt(y) }));
  const n = ring.length;
  let twiceArea = 0n;
  for (let i = 0; i < n; i++) {
    const prev = ring.at(i-1)!, a = ring[i]!, b = ring[(i+1)%n]!;
    twiceArea += a.x*b.y - a.y*b.x;
    // Adjacent edges may only meet at a. Reject a collinear reversal.
    if (!cross(prev,a,b)) check(onSegment(prev,b,a), "Overlapping adjacent edges");
  }
  check(twiceArea !== 0n, "Zero polygon area");
  for (let i = 0; i < n; i++) {
    for (let j = i+2; j < n; j++) {
      if (i === 0 && j === n-1) continue;
      check(!intersects(ring[i]!, ring[i+1]!, ring[j]!, ring[(j+1)%n]!), "Intersecting polygon edges");
    }
  }
}
