import { mmToNm, nm, type Diagnostic, type Microdegrees, type Point } from "../contracts/index.ts";
import { context, orientation, point, type SourceForm } from "./model.ts";
import { atomAt, children, field, need, one, optional, property, value, type Form } from "./sexpr.ts";

function positive(raw: string) {
  const n = mmToNm(raw);
  if (n <= 0) throw Error("Expected a positive dimension");
  return n;
}

function absolute(anchor: Point<"board">, local: Point<"local">, angle: Microdegrees): Point<"board"> {
  // Stored back-side coordinates already include the flip. Avoid a second mirror.
  const radians = angle * Math.PI / 180_000_000;
  const c = Math.cos(radians), s = Math.sin(radians);
  return { frame: "board",
    x: nm(anchor.x + Math.round(c * local.x - s * local.y)),
    y: nm(anchor.y + Math.round(s * local.x + c * local.y)) };
}

function drill(node: Form) {
  const item = one(node, "drill");
  if (!item) return null;
  const slot = value(item) === "oval";
  const width = positive(value(item, slot ? 1 : 0));
  const offset = one(item, "offset");
  return { width, height: slot ? positive(value(item, 2)) : width,
    offset: offset ? point("local", offset) : null };
}

function layers(node: Form) {
  const list = need(node, "layers");
  const names = list.items.flatMap(item => "value" in item ? [item.value] : []);
  if (!names.length) throw Error("Missing layers");
  return names;
}
const xy = (form: Form) => point("board", form);
function points(node: Form) {
  const pts = need(node, "pts");
  if (children(pts).some(child => child.tag !== "xy")) throw Error("Unsupported polygon vertex");
  return children(pts, "xy").map(xy);
}

export function board(doc: SourceForm, diagnostics: Diagnostic[]) {
  const { root } = doc;
  const { identity, warn } = context(doc, "board", diagnostics);
  const names = new Set<string>();
  const codes = new Map<string, string>();
  const modern = doc.origin.formatVersion === "20260206";
  for (const entry of children(root, "net")) {
    const first = atomAt(entry);
    const name = first.quoted ? first.value : value(entry, 1);
    if (!first.quoted) {
      if (!/^\d+$/.test(first.value) || codes.has(first.value)) throw Error("Invalid net code");
      codes.set(first.value, name);
    }
    if (names.has(name)) throw Error("Duplicate net name");
    names.add(name);
  }
  function net(node: Form) {
    const item = one(node, "net"), stated = one(node, "net_name");
    if (stated && stated.items.length !== 1) throw Error("Invalid net_name");
    if (!item) {
      if (stated && value(stated)) throw Error("Missing net assignment");
      return "";
    }
    const a = atomAt(item);
    const name = a.quoted ? a.value : codes.get(a.value) ?? (a.value === "0" ? "" : undefined);
    if (name === undefined || (!modern && a.quoted && !names.has(name))) throw Error("Unknown net");
    if (item.items.length > 2 || (item.items.length === 2 && value(item, 1) !== name) ||
        (stated && value(stated) !== name)) throw Error("Net name and code disagree");
    if (name) names.add(name);
    return name;
  }
  const stack = children(need(root, "layers")).map(n => ({ number: n.tag, name: value(n), type: value(n, 1) }));
  const footprints = children(root, "footprint").map(fp => {
    const at = need(fp, "at");
    const anchor = xy(at), angle = orientation(at);
    if (angle % 90_000_000) warn(fp, "rounded", "Rotated pad centres rounded to the nearest nm.");
    const ref = property(fp, "Reference")?.value;
    if (!ref) warn(fp, "reference", "Footprint has no reference. Cross-probing unavailable.");
    return { ...identity(fp), library: value(fp), ref, value: property(fp, "Value")?.value,
      path: optional(fp, "path"), layer: field(fp, "layer"), anchor, angle,
      attributes: one(fp, "attr")?.items.flatMap(item => "value" in item ? [item.value] : []) ?? [],
      models: children(fp, "model").map(n => value(n)),
      pads: children(fp, "pad").map(pad => {
        const placement = need(pad, "at"), size = need(pad, "size");
        const local = point("local", placement);
        const shape = value(pad, 2);
        if (!["rect", "circle", "oval", "roundrect"].includes(shape) || one(pad, "padstack")) {
          warn(pad, "pad", "Complex pad retained. Do not use its bounding size for contact checks.");
        }
        return { ...identity(pad), padstack: !!one(pad,"padstack"), pin: value(pad), type: value(pad, 1), shape, net: net(pad),
          local, centre: absolute(anchor, local, angle), angle: orientation(placement),
          width: positive(value(size)), height: positive(value(size, 1)), drill: drill(pad),
          layers: layers(pad), roundRectRatio: optional(pad, "roundrect_rratio") };
      }) };
  });
  const traces = children(root).filter(n => ["segment", "arc"].includes(n.tag)).map(n => ({
    ...identity(n), net: net(n), layer: field(n, "layer"), width: positive(field(n, "width")),
    start: xy(need(n, "start")), mid: n.tag === "arc" ? xy(need(n, "mid")) : null, end: xy(need(n, "end")),
  }));
  const vias = children(root, "via").map(n => ({
    ...identity(n), net: net(n), centre: xy(need(n, "at")), diameter: positive(field(n, "size")),
    drill: drill(n), layers: layers(n), type: n.items[0] && "value" in n.items[0] ? value(n) : "through",
  }));
  const zones = children(root, "zone").map(n => {
    warn(n, "storedFill", "Stored zone polygons only. Fill freshness is unknown.");
    return { ...identity(n), net: net(n), keepout: !!one(n, "keepout"),
      layers: one(n, "layer") ? [field(n, "layer")] : layers(n),
      outlines: children(n, "polygon").map(points),
      fills: children(n, "filled_polygon").map(p => ({ layer: field(p, "layer"), points: points(p) })) };
  });
  const outlines = children(root).filter(n => n.tag.startsWith("gr_") && optional(n, "layer") === "Edge.Cuts")
    .map(n => ({ ...identity(n), kind: n.tag, points: n.tag === "gr_poly" ? points(n) :
      children(n).filter(p => ["start", "mid", "end", "center"].includes(p.tag)).map(xy) }));
  // Retain evidence of omitted graphics without projecting vertices or contacts.
  // Bound distinct assignments independently of polygon count and vertex count.
  const copper = new Set(stack.map(layer => layer.name).filter(name => name.endsWith(".Cu")));
  const omittedLayers = new Set<string>(), omittedNets = new Set<string>();
  let unassignedCopper = false;
  for (const polygon of children(root, "gr_poly")) {
    const layer = field(polygon, "layer");
    if (layer.endsWith(".Cu")) {
      if (!copper.has(layer)) throw Error("Unknown polygon copper layer");
      const name = net(polygon);
      if (name) omittedNets.add(name);
      else unassignedCopper = true;
      if (omittedNets.size > 20_000) throw Error("Too many polygon net assignments");
    } else if (!["F.Mask", "B.Mask", "F.SilkS", "B.SilkS"].includes(layer)) continue;
    omittedLayers.add(layer);
    if (omittedLayers.size > 64 + 4) throw Error("Too many polygon layers");
  }
  const omittedPolygons = { layers: [...omittedLayers], nets: [...omittedNets], unassignedCopper };
  const general = one(root, "general");
  const thickness = general && optional(general, "thickness");
  return { stack, thickness: thickness ? positive(thickness) : null, nets: [...names].filter(Boolean),
    footprints, traces, vias, zones, outlines, omittedPolygons };
}
export type Board = ReturnType<typeof board>;
