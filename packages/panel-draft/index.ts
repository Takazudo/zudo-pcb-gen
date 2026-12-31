/** Experimental in-memory author format. No project, generator or host entry point. */
import { clockwise, mmToNm, nm, nmToMm, objectId, type Nm } from "../contracts/index.ts";
import { readAssembly, worldPoint, type Transform } from "../project/assembly.ts";
import { byId, check, fields, freeze, id, list, lookup, parse, scope, unique } from "../project/check.ts";
import { checkSimple, containHole, majorDirection, normalizeRing, type Hole, type XY } from "./geometry.ts";
export type { Hole, Rectangle, Slot, XY } from "./geometry.ts";

const version = "panel-draft/1";
const layers = ["F.Cu", "B.Cu", "F.Mask", "B.Mask", "F.SilkS", "B.SilkS"] as const;
export type Layer = typeof layers[number];
export type Graphic = Readonly<{
  id: string; kind: "polygon"; layer: Layer; closed: true; filled: true; points: readonly XY[];
}>;
type Immutable<T> = T extends number | string ? T : { readonly [K in keyof T]: Immutable<T[K]> };

function length(value: unknown) {
  check(typeof value === "string", "Expected decimal mm string");
  return mmToNm(value);
}

function positive(value: unknown) {
  const n = length(value);
  check(n > 0, "Expected positive size");
  return n;
}

function pair(input: unknown, read = length): XY {
  const [x, y] = list(input, 2, read, 2);
  return [x!, y!];
}

function hole(input: unknown): Hole {
  const h = fields(input, "id kind center", "diameter size clockwise");
  const common = { id: id(h.id), center: pair(h.center) };
  if (h.kind === "round") {
    fields(h, "id kind center diameter");
    return { ...common, kind: h.kind, diameter: positive(h.diameter) };
  }
  check(h.kind === "slot", "Expected round or slot NPTH");
  fields(h, "id kind center size clockwise");
  const size = pair(h.size, positive);
  check(size[0] !== size[1], "Slot sizes must differ");
  const degrees = h.clockwise;
  check(degrees === 0 || degrees === 90 || degrees === 180 || degrees === 270, "Expected quarter turn");
  return { ...common, kind: h.kind, size, angle: clockwise(degrees * 1_000_000) };
}

function read(input: string | Uint8Array) {
  const maxBytes = 256 * 1024;
  check(typeof input === "string" || input instanceof Uint8Array, "Expected JSON text or UTF-8 bytes");
  check(input.length <= maxBytes && (typeof input !== "string" ||
    new TextEncoder().encode(input).byteLength <= maxBytes), "Panel draft exceeds 256 KiB");
  const d = fields(parse(input), "version id outline thickness holes graphics", "occurrences");
  check(d.version === version, "Unsupported panel draft version");
  const design = scope(d.id);
  const rect = fields(d.outline, "start end");
  const outline = { start: pair(rect.start), end: pair(rect.end) };
  check(outline.start[0] < outline.end[0] && outline.start[1] < outline.end[1], "Invalid rectangle");
  const thickness = positive(d.thickness);
  const holes = list(d.holes, 64, hole).sort(byId);
  for (const h of holes) containHole(outline, h);

  let remaining = 512;
  const graphics = list(d.graphics, 64, (v): Graphic => {
    const g = fields(v, "id kind layer closed filled points");
    check(g.kind === "polygon" && g.closed === true && g.filled === true, "Expected closed filled polygon");
    const layer = layers.find(l => l === g.layer);
    check(layer, "Unsupported artwork layer");
    // Allow at most one extra input point for an explicit closing vertex.
    const points = normalizeRing(list(g.points, 65, p => pair(p), 3), outline);
    remaining -= points.length;
    check(remaining >= 0, "Exceeded 512 total vertices");
    return { id: id(g.id), kind: g.kind, layer, closed: true, filled: true, points };
  }).sort(byId);
  unique([...holes, ...graphics].map(item => item.id), "panel feature ID");

  const rows = d.occurrences === undefined ? [] : d.occurrences;
  check(Array.isArray(rows), "Expected occurrence list");
  const occurrences = rows.length ? readAssembly({ version: 1, instances: rows, pairs: [] }, true).instances : [];
  for (const { design: target, transform } of occurrences) {
    check(target === design, "Unknown panel design");
    if (!transform) continue;
    // Canonicalize JSON -0. Each world axis depends on one local axis only,
    // so these opposite corners cover all extrema, even on a blank panel.
    transform.rotation = transform.rotation.map(row => row.map(n => n || 0));
    worldPoint(transform, [...outline.start, nm(0)]);
    worldPoint(transform, [...outline.end, thickness]);
  }
  for (const graphic of graphics) checkSimple(graphic.points);
  return { version, id: design, outline, thickness, holes, graphics, occurrences } as const;
}

export type PanelDraft = Immutable<ReturnType<typeof read>>;

export function parseDraft(input: string | Uint8Array): PanelDraft {
  return freeze(read(input));
}

const mm = (point: readonly Nm[]) => point.map(nmToMm);

/** Serialize a parsed draft, omitting all derived world geometry. */
export function serializeDraft(draft: PanelDraft): string {
  const { id, outline, thickness, holes, graphics, occurrences } = draft;
  return JSON.stringify({ version, id, outline: { start: mm(outline.start), end: mm(outline.end) },
    thickness: nmToMm(thickness),
    holes: holes.map(h => {
      const common = { id: h.id, kind: h.kind, center: mm(h.center) };
      return h.kind === "round" ? { ...common, diameter: nmToMm(h.diameter) } :
        { ...common, size: mm(h.size), clockwise: h.angle / 1_000_000 };
    }),
    graphics: graphics.map(g => ({ ...g, points: g.points.map(mm) })),
    occurrences: occurrences.map(({ id, design, transform }) => transform ? { id, design, transform: {
      origin: mm(transform.origin), translation: mm(transform.translation), rotation: transform.rotation,
    } } : { id, design }),
  });
}

function direction(t: Transform, turn: number) {
  const column = turn % 2, sign = turn < 2 ? 1 : -1;
  const axis = (i: number) => sign * t.rotation[i]![column]! || 0;
  return [axis(0), axis(1), axis(2)] as const;
}

function project(draft: PanelDraft, occurrenceId: string) {
  const { id, design, transform } = lookup(draft.occurrences, occurrenceId);
  const key = objectId("panel:" + design + ":" + id);
  // The project helper accepts mutable rotation rows. Keep the input immutable.
  const t = transform && { ...transform, rotation: transform.rotation.map(row => [...row]) };
  const back = nm(0), front = draft.thickness;
  const { start: [x,y], end: [u,v] } = draft.outline;
  const corners: XY[] = [[x,y], [u,y], [u,v], [x,v]];
  const outline = t && {
    back: corners.map(p => worldPoint(t, [...p, back])),
    front: corners.map(p => worldPoint(t, [...p, front])),
  };
  const holes = draft.holes.map(local => ({
    key: objectId(key + ":hole:" + local.id), local,
    world: t && {
      center: worldPoint(t, [...local.center, back]),
      frontCenter: worldPoint(t, [...local.center, front]),
      majorAxis: local.kind === "slot" ? direction(t, majorDirection(local)) : null,
    },
  }));
  const graphics = draft.graphics.map(local => ({
    key: objectId(key + ":graphic:" + local.id), local,
    world: t && local.points.map(p => worldPoint(t, [...p, local.layer.startsWith("F.") ? front : back])),
  }));
  return { id, design, key, outline, holes, graphics };
}

export type Projection = Immutable<ReturnType<typeof project>>;

export function projectOccurrence(draft: PanelDraft, occurrenceId: string): Projection {
  return freeze(project(draft, occurrenceId));
}
