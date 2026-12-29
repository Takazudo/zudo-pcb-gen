import { bounds, inBore, inside, intersects, overlapping, type Shape } from "./geometry.ts";

type Surface = { shape: Shape; bore?: Shape | undefined };
type Box = ReturnType<typeof bounds>;
type Tree = Shape | (Box & { first: Tree; second: Tree });
type Point = Shape["points"][number];

// Preserve contour locality and split by count for bounded depth even with
// coincident coordinates. Build once per inspected shape, in linear space/time.
// Leaves are open edge sets: only the full polygon can have an interior.
export function spatialContact(charge: (work: number) => void) {
  const trees = new Map<Shape,Tree>();
  function build(shape: Shape, start: number, end: number): Tree {
    const { radius } = shape;
    if (end-start <= 8) {
      charge(end-start);
      const edges = shape.edges.slice(start,end);
      const points = edges.flat();
      return { ...bounds(points,radius), radius, points, edges, closed:false };
    }
    const mid = Math.floor((start+end)/2);
    const first = build(shape,start,mid), second = build(shape,mid,end);
    return { first, second,
      left:Math.min(first.left,second.left), top:Math.min(first.top,second.top),
      right:Math.max(first.right,second.right), bottom:Math.max(first.bottom,second.bottom) };
  }
  function tree(shape: Shape) {
    let root = trees.get(shape);
    if (!root) {
      root = build(shape,0,shape.edges.length);
      trees.set(shape,root);
    }
    return root;
  }

  // XOR the original even-odd ray test over every possible crossing,
  // including exact vertices. Retraced seams were removed before indexing.
  function parity(p: Point, node: Tree): boolean {
    charge(1);
    if (node.right < p.x || node.bottom < p.y || node.top > p.y) return false;
    if ("first" in node) return parity(p,node.first) !== parity(p,node.second);
    charge(node.edges.length);
    return inside(p,{ ...node, closed:true });
  }
  function touch(a: Tree, b: Tree): boolean {
    charge(1);
    if (!overlapping(a,b)) return false;
    if ("first" in a) return touch(b,a.first) || touch(b,a.second);
    if ("first" in b) return touch(a,b.first) || touch(a,b.second);
    charge(a.edges.length*b.edges.length);
    return intersects(a,b);
  }
  function excluded(s: Shape, hole?: Shape) {
    if (!hole || s.left<=hole.left || s.top<=hole.top || s.right>=hole.right || s.bottom>=hole.bottom)
      return false;
    charge(s.points.length);
    return inBore(s,hole);
  }
  return (a: Surface,b: Surface) => {
    const x = a.shape, y = b.shape;
    if (!overlapping(x,y)) return false;
    if (x.edges.length<=8 && y.edges.length<=8) {
      charge(x.edges.length*y.edges.length + (x.closed?x.edges.length:0) + (y.closed?y.edges.length:0));
      if (!intersects(x,y)) return false;
    } else if (!(y.closed && parity(x.edges[0]![0],tree(y))) &&
               !(x.closed && parity(y.edges[0]![0],tree(x))) && !touch(tree(x),tree(y))) return false;
    return !excluded(x,b.bore) && !excluded(y,a.bore);
  };
}
