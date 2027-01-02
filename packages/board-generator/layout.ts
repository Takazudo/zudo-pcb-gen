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
  readonly related: InvalidBoard[] = [];
  readonly code: string;
  readonly remedy: string;
  constructor(code: string, message: string, remedy: string) {
    super(code === "layout" && !message.startsWith("$") ? "$ — " + message : message);
    this.code = "board." + code;
    this.remedy = remedy;
  }
}

function invalid(message: string): never {
  throw new InvalidBoard("layout", message,
    "Use a complete v1 layout, decimal mm strings, front placements and two copper layers.");
}

function keys(value: object, fields: string, path = "$") {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(" ") !== fields ||
      !fields.split(" ").every(field => Object.hasOwn(value, field))) {
    invalid(path + " — Expected exactly these fields — " + fields);
  }
}

function length(raw: string, field: string, coordinate = false): Nm {
  let n: Nm;
  try { n = mmToNm(raw); } catch { invalid(field + " — Expected a decimal mm string" + (typeof raw === "number" ? ", received " + raw : "")); }
  // Stay within KiCad's signed board coordinates with headroom for local offsets.
  if (Math.abs(n) > 1_000_000_000 || (!coordinate && n <= 0)) invalid(field + " — Out of range");
  return n;
}

function point(pair: XY, path: string): Point<"board"> {
  if (!Array.isArray(pair) || pair.length !== 2) invalid(path + " — Expected [x, y] in mm");
  return { frame: "board", x: length(pair[0], path + "[0]", true), y: length(pair[1], path + "[1]", true) };
}

const compareId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export function validate(layout: Layout, design: LogicalDesign) {
  keys(layout, "outline placements segments stackup version vias");
  keys(layout.stackup, "layers thickness", "$.stackup");
  keys(layout.outline, "end start", "$.outline");
  const { layers } = layout.stackup;
  if (layout.version !== 1) invalid("$.version — Expected 1");
  if (!Array.isArray(layers) || layers.length !== 2 ||
      layers[0] !== "F.Cu" || layers[1] !== "B.Cu") invalid("$.stackup.layers — Expected F.Cu and B.Cu");
  const thickness = length(layout.stackup.thickness, "$.stackup.thickness");
  const start = point(layout.outline.start, "$.outline.start"), end = point(layout.outline.end, "$.outline.end");
  if (end.x <= start.x || end.y <= start.y) invalid("$.outline — Outline must run from top left to bottom right");
  if (!Array.isArray(layout.placements) || layout.placements.length > 32 ||
      !Array.isArray(layout.segments) || !Array.isArray(layout.vias) ||
      layout.segments.length + layout.vias.length > 1024) invalid("Invalid or oversized layout collections");

  // Collect independent row failures in author order. Never render a partial plan.
  const errors: InvalidBoard[] = [];
  function collect<T>(rows: readonly T[], read: (row: T, i: number) => void) {
    Array.from(rows).forEach((row, i) => {
      try { read(row, i); }
      catch (error) {
        if (!(error instanceof InvalidBoard)) throw error;
        errors.push(error);
      }
    });
  }
  const placements = new Map<string, { at: Point<"board">; angle: Microdegrees }>();
  const declared = new Set<string>();
  const paths = new Map<string,string>();
  collect(layout.placements, (p, i) => {
    const path = `$.placements[${i}]`;
    keys(p, "at clockwise component", path);
    if (!design.components.some(c => c.id === p.component)) invalid(path + ".component — Unknown component");
    if (declared.has(p.component)) invalid(path + ".component — Repeated placement for " + p.component);
    declared.add(p.component);
    paths.set("part:" + p.component, path);
    if (![0, 90, 180, 270].includes(p.clockwise))
      invalid(path + ".clockwise — " + p.component + " requires 0, 90, 180 or 270 degrees" +
        (typeof p.clockwise === "number" ? ", received " + p.clockwise : ""));
    const at = point(p.at, path + ".at");
    // All supported libraries have one centred pad or a symmetric pair.
    if (at.x <= start.x || at.y <= start.y || at.x >= end.x || at.y >= end.y)
      invalid(path + ".at — " + p.component + " anchor reaches outside the outline");
    placements.set(p.component, { at, angle: clockwise(p.clockwise * 1_000_000) });
  });
  for (const part of design.components) {
    if (!declared.has(part.id)) errors.push(new InvalidBoard("layout", "$.placements — Missing placement for " + part.id,
      "Add one placement per component."));
  }

  function conductor(c: Segment | Via, path: string) {
    if (typeof c.id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(c.id))
      invalid(path + ".id — Expected stable lowercase copper ID");
    if (paths.has(c.id)) invalid(path + ".id — Duplicate copper ID " + c.id + " at " + paths.get(c.id));
    paths.set(c.id, path);
    if (!design.nets.some(n => n.id === c.net)) invalid(path + ".net — Unknown net on " + c.id);
    return { id: c.id, net: c.net };
  }
  function segment(s: Segment, i: number) {
    const path = `$.segments[${i}]`;
    keys(s, "end id layer net start width", path);
    const item = conductor(s, path);
    const start = point(s.start, path + ".start"), end = point(s.end, path + ".end");
    if (!layers.includes(s.layer)) invalid(path + ".layer — " + s.id + " requires F.Cu or B.Cu");
    if ((start.x === end.x) === (start.y === end.y))
      invalid(path + " — " + s.id + " requires a nonzero orthogonal segment");
    return { ...item, layer: s.layer, start, end, width: length(s.width, path + ".width") };
  }
  function via(v: Via, i: number) {
    const path = `$.vias[${i}]`;
    keys(v, "at diameter drill id net", path);
    const item = conductor(v, path);
    const diameter = length(v.diameter, path + ".diameter"), drill = length(v.drill, path + ".drill");
    if (drill >= diameter) invalid(path + ".drill — " + v.id + " drill must be smaller than diameter");
    return { ...item, at: point(v.at, path + ".at"), diameter, drill };
  }
  const segments: ReturnType<typeof segment>[] = [], vias: ReturnType<typeof via>[] = [];
  collect(layout.segments, (s,i) => segments.push(segment(s,i)));
  collect(layout.vias, (v,i) => vias.push(via(v,i)));
  if (errors.length) {
    const [first, ...rest] = errors;
    first!.related.push(...rest);
    throw first;
  }
  segments.sort(compareId);
  vias.sort(compareId);
  return { start, end, thickness, placements, segments, vias, paths };
}

export type Plan = Omit<ReturnType<typeof validate>, "paths"> & { paths?: Map<string,string> };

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
    a: Point<"board">, b: Point<"board">, w: Nm, h: Nm, component?: string) {
    const path = plan.paths?.get(component ? "part:" + component : id) ?? "$";
    const left = 2 * Math.min(a.x, b.x) - w, right = 2 * Math.max(a.x, b.x) + w;
    const top = 2 * Math.min(a.y, b.y) - h, bottom = 2 * Math.max(a.y, b.y) + h;
    if (left <= 2 * plan.start.x || right >= 2 * plan.end.x ||
        top <= 2 * plan.start.y || bottom >= 2 * plan.end.y) invalid(path + " — " + id + " reaches outside the outline");
    for (const box of boxes) {
      if (layer !== "both" && box.layer !== "both" && box.layer !== layer) continue;
      if (left > box.right || right < box.left || top > box.bottom || bottom < box.top) continue;
      if (net !== box.net || (pad && box.pad) || (layer === "both" && box.layer === "both")) {
        // Midpoint of the intersecting envelopes, not a calculated short.
        const x = (Math.max(left,box.left) + Math.min(right,box.right)) / 4e6;
        const y = (Math.max(top,box.top) + Math.min(bottom,box.bottom)) / 4e6;
        const side = layer === "both" ? box.layer : layer;
        invalid(`${path} — ${id} (${net}) overlaps the envelope of ${box.id} (${box.net}) on ${side === "both" ? "F.Cu and B.Cu" : side}, envelope centre x=${x}, y=${y} mm`);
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
    const pad = add(id, net, "F.Cu", true, centre, centre, width, height, component);
    const old = components.get(component) ?? pad;
    const bounds = {
      left: Math.min(old.left, pad.left), right: Math.max(old.right, pad.right),
      top: Math.min(old.top, pad.top), bottom: Math.max(old.bottom, pad.bottom),
    };
    for (const [other, box] of components) {
      if (other !== component && bounds.left <= box.right && bounds.right >= box.left &&
          bounds.top <= box.bottom && bounds.bottom >= box.top) {
        invalid((plan.paths?.get("part:" + component) ?? "$") + " — " + component + " overlaps the footprint envelope of " + other);
      }
    }
    components.set(component, bounds);
    return centre;
  };
}
