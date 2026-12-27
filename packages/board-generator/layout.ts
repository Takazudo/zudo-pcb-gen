import { clockwise, mmToNm, nm, type Microdegrees, type Nm, type Point } from "../contracts/index.ts";
import type { LogicalDesign } from "../circuit/index.ts";

type XY = readonly [string, string];
type Layer = "F.Cu" | "B.Cu";
export type Placement = Readonly<{ component: string; at: XY; clockwise: 0 | 90 | 180 | 270 }>;
type Segment = Readonly<{ id: string; net: string; layer: Layer; start: XY; end: XY; width: string }>;
type Via = Readonly<{ id: string; net: string; at: XY; diameter: string; drill: string }>;
export type Layout = Readonly<{
  version: 1;
  outline: Readonly<{ start: XY; end: XY }>;
  stackup: Readonly<{ layers: readonly ["F.Cu", "B.Cu"]; thickness: string }>;
  placements: readonly Placement[];
  segments: readonly Segment[];
  vias: readonly Via[];
}>;

export class InvalidBoard extends Error {
  readonly code: string;
  readonly remedy: string;
  constructor(code: string, message: string, remedy: string) {
    super(message);
    this.code = "board." + code;
    this.remedy = remedy;
  }
}

function invalid(message: string): never {
  throw new InvalidBoard("layout", message,
    "Use a complete v1 layout, decimal mm strings, front placements and two copper layers.");
}

function keys(value: object, fields: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(" ") !== fields ||
      !fields.split(" ").every(field => Object.hasOwn(value, field))) {
    invalid("Expected exactly these fields — " + fields);
  }
}

function length(raw: string, field: string, coordinate = false): Nm {
  let n: Nm;
  try { n = mmToNm(raw); } catch { invalid("Invalid decimal mm for " + field); }
  // Stay within KiCad's signed board coordinates with headroom for local offsets.
  if (Math.abs(n) > 1_000_000_000 || (!coordinate && n <= 0)) invalid("Out of range " + field);
  return n;
}

function point(pair: XY): Point<"board"> {
  if (!Array.isArray(pair) || pair.length !== 2) invalid("Expected [x, y] in mm");
  return { frame: "board", x: length(pair[0], "x", true), y: length(pair[1], "y", true) };
}

const compareId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export function validate(layout: Layout, design: LogicalDesign) {
  keys(layout, "outline placements segments stackup version vias");
  keys(layout.stackup, "layers thickness");
  keys(layout.outline, "end start");
  const { layers } = layout.stackup;
  if (layout.version !== 1 || !Array.isArray(layers) || layers.length !== 2 ||
      layers[0] !== "F.Cu" || layers[1] !== "B.Cu") invalid("Unsupported layout or stackup");
  const thickness = length(layout.stackup.thickness, "thickness");
  const start = point(layout.outline.start), end = point(layout.outline.end);
  if (end.x <= start.x || end.y <= start.y) invalid("Outline must run from top left to bottom right");
  if (!Array.isArray(layout.placements) || layout.placements.length > 32 ||
      !Array.isArray(layout.segments) || !Array.isArray(layout.vias) ||
      layout.segments.length + layout.vias.length > 1024) invalid("Invalid or oversized layout collections");

  const placements = new Map<string, { at: Point<"board">; angle: Microdegrees }>();
  for (const p of layout.placements) {
    keys(p, "at clockwise component");
    if (!design.components.some(c => c.id === p.component) || placements.has(p.component) ||
        ![0, 90, 180, 270].includes(p.clockwise)) invalid("Unknown, repeated or invalid component placement");
    placements.set(p.component, { at: point(p.at), angle: clockwise(p.clockwise * 1_000_000) });
  }
  for (const part of design.components) {
    if (!placements.has(part.id)) invalid("Missing placement for " + part.id);
  }

  const ids = new Set<string>();
  function conductor(c: Segment | Via) {
    if (typeof c.id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(c.id) || ids.has(c.id)) {
      invalid("Expected unique stable lowercase copper IDs");
    }
    ids.add(c.id);
    if (!design.nets.some(n => n.id === c.net)) invalid("Unknown net on " + c.id);
    return { id: c.id, net: c.net };
  }
  const segments = Array.from(layout.segments, (s: Segment) => {
    keys(s, "end id layer net start width");
    const start = point(s.start), end = point(s.end);
    if ((start.x === end.x) === (start.y === end.y) || !layers.includes(s.layer)) {
      invalid("Expected a nonzero orthogonal segment on a copper layer");
    }
    return { ...conductor(s), layer: s.layer, start, end, width: length(s.width, "width") };
  }).sort(compareId);
  const vias = Array.from(layout.vias, (v: Via) => {
    keys(v, "at diameter drill id net");
    const diameter = length(v.diameter, "diameter"), drill = length(v.drill, "drill");
    if (drill >= diameter) invalid("Via drill must be smaller than diameter");
    return { ...conductor(v), at: point(v.at), diameter, drill };
  }).sort(compareId);
  return { start, end, thickness, placements, segments, vias };
}

export type Plan = ReturnType<typeof validate>;

// Conservative axis-aligned envelopes. Double nm keeps odd widths exact.
// A pass here never establishes clearance, connectivity or manufacturability.
export function geometry(plan: Plan) {
  type Box = {
    id: string; net: string; layer: Layer | "both"; pad: boolean;
    left: number; right: number; top: number; bottom: number;
  };
  const boxes: Box[] = [];
  const components = new Map<string, Pick<Box, "left" | "right" | "top" | "bottom">>();
  function add(id: string, net: string, layer: Box["layer"], pad: boolean,
    a: Point<"board">, b: Point<"board">, w: Nm, h: Nm) {
    const left = 2 * Math.min(a.x, b.x) - w, right = 2 * Math.max(a.x, b.x) + w;
    const top = 2 * Math.min(a.y, b.y) - h, bottom = 2 * Math.max(a.y, b.y) + h;
    if (left <= 2 * plan.start.x || right >= 2 * plan.end.x ||
        top <= 2 * plan.start.y || bottom >= 2 * plan.end.y) invalid(id + " reaches outside the outline");
    for (const box of boxes) {
      if (layer !== "both" && box.layer !== "both" && box.layer !== layer) continue;
      if (left > box.right || right < box.left || top > box.bottom || bottom < box.top) continue;
      if (net !== box.net || (pad && box.pad) || (layer === "both" && box.layer === "both")) {
        invalid(id + " overlaps the envelope of " + box.id);
      }
    }
    const box = { id, net, layer, pad, left, right, top, bottom };
    boxes.push(box);
    return box;
  }
  for (const s of plan.segments) add(s.id, s.net, s.layer, false, s.start, s.end, s.width, s.width);
  for (const v of plan.vias) add(v.id, v.net, "both", false, v.at, v.at, v.diameter, v.diameter);
  return (id: string, net: string, component: string, local: Point<"local">, width: Nm, height: Nm) => {
    const { at, angle } = plan.placements.get(component)!;
    let { x, y } = local;
    for (let i = 0; i < angle; i += 90_000_000) {
      [x, y] = [nm(-y), x];
      [width, height] = [height, width];
    }
    const centre = { frame: "board", x: nm(at.x + x), y: nm(at.y + y) } as const;
    const pad = add(id, net, "F.Cu", true, centre, centre, width, height);
    const old = components.get(component) ?? pad;
    const bounds = {
      left: Math.min(old.left, pad.left), right: Math.max(old.right, pad.right),
      top: Math.min(old.top, pad.top), bottom: Math.max(old.bottom, pad.bottom),
    };
    for (const [other, box] of components) {
      if (other !== component && bounds.left <= box.right && bounds.right >= box.left &&
          bounds.top <= box.bottom && bounds.bottom >= box.top) {
        invalid(component + " overlaps the footprint envelope of " + other);
      }
    }
    components.set(component, bounds);
    return centre;
  };
}
