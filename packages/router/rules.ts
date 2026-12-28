import { mmToNm } from "../contracts/index.ts";
import type { Board } from "../kicad/index.ts";

// Exact mm strings. Version one applies one explicit rule set to every net.
export const defaults = Object.freeze({
  width: "0.32", minimumWidth: "0.25", clearance: "0.25", edge: "0.5",
  via: "1", drill: "0.5", minimumDrill: "0.3", minimumRing: "0.2",
});
export type Rules = { readonly [K in keyof typeof defaults]: string };

export function resolveRules(input: Rules) {
  if (JSON.stringify(Object.keys(input).sort()) !== JSON.stringify(Object.keys(defaults).sort()))
    throw Error("Expected all routing rules and no overrides");
  const r = {} as Record<keyof Rules, number>;
  for (const key of Object.keys(defaults) as (keyof Rules)[]) {
    const value = mmToNm(input[key]);
    if (value <= 0 || value > 10_000_000) throw Error("Invalid rule " + key);
    r[key] = value;
  }
  if (r.width < r.minimumWidth || r.drill < r.minimumDrill || r.via - r.drill < 2 * r.minimumRing)
    throw Error("Requested conductor violates minimum rules");
  return r;
}

export type XY = readonly [number, number];
export function box(id: string, net: string, layer: string, a: XY, b: XY, width: number, height = width) {
  // Half-nm coordinates, including for odd diameters and end caps.
  return { id, net, layer,
    left: 2 * Math.min(a[0], b[0]) - width, right: 2 * Math.max(a[0], b[0]) + width,
    top: 2 * Math.min(a[1], b[1]) - height, bottom: 2 * Math.max(a[1], b[1]) + height };
}
export type Box = ReturnType<typeof box>;

export function conflict(a: Box, b: Box, gap: number) {
  if (a.layer !== "*" && b.layer !== "*" && a.layer !== b.layer) return false;
  if (a.net === b.net && a.layer !== "*" && b.layer !== "*") return false;
  if (a.net === b.net && (a.layer === "*" || b.layer === "*") &&
      (a.id.startsWith("track:") || b.id.startsWith("track:"))) return false;
  return a.left < b.right + gap * 2 && b.left < a.right + gap * 2 &&
    a.top < b.bottom + gap * 2 && b.top < a.bottom + gap * 2;
}

const xy = ({ x, y }: { x: number; y: number }): XY => [x, y];

// Only for a freshly replayed v1 board. Native edits, including locks or
// keepouts that would be lost in projection, are rejected before this step.
export function obstacles(board: Board, r: ReturnType<typeof resolveRules>) {
  const outline = board.outlines[0];
  if (board.outlines.length !== 1 || outline?.kind !== "gr_rect" || outline.points.length !== 2 ||
      board.zones.length || board.stack.filter(l => l.name.endsWith(".Cu")).map(l => l.name).join() !== "F.Cu,B.Cu")
    throw Error("Unsupported routing geometry");
  const [start, end] = outline.points;
  const area = box("edge", "", "*", xy(start!), xy(end!), -2 * r.edge);
  const all: Box[] = [];
  function blocker(c: Box) {
    if (c.left < area.left || c.top < area.top || c.right > area.right || c.bottom > area.bottom) return area;
    return all.find(b => conflict(c, b, r.clearance));
  }
  function add(c: Box) {
    const hit = blocker(c);
    if (hit) throw Error("Clearance between " + c.id + " and " + hit.id);
    all.push(c);
  }
  for (const fp of board.footprints) for (const p of fp.pads) {
    if (fp.layer !== "F.Cu" || p.type !== "smd" || !["rect", "circle"].includes(p.shape) ||
        p.angle % 90_000_000) throw Error("Unsupported pad");
    const rotate = p.angle % 180_000_000;
    add(box("pad:" + fp.ref + "." + p.pin, p.net, "F.Cu", xy(p.centre), xy(p.centre),
      rotate ? p.height : p.width, rotate ? p.width : p.height));
  }
  for (const t of board.traces) {
    if (t.mid || (t.start.x !== t.end.x && t.start.y !== t.end.y) || t.width < r.minimumWidth)
      throw Error("Unsupported or narrow trace");
    add(box("track:" + t.uuid, t.net, t.layer, xy(t.start), xy(t.end), t.width));
  }
  for (const v of board.vias) {
    if (v.type !== "through" || !v.drill || v.drill.width < r.minimumDrill ||
        v.diameter - v.drill.width < 2 * r.minimumRing) throw Error("Via violates rules");
    add(box("via:" + v.uuid, v.net, "*", xy(v.centre), xy(v.centre), v.diameter));
  }
  return { all, blocker };
}
