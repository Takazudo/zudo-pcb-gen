import { generateBoard, updateBoard, type Generation, type Layout, type Previous } from "../board-generator/index.ts";
import { sha256 } from "../circuit/index.ts";
import { inspectCopper } from "../connectivity/index.ts";
import { mmToNm, nm, nmToMm, request, type Request } from "../contracts/index.ts";
import { box, conflict, defaults, obstacles, resolveRules, type Rules, type XY } from "./rules.ts";

export { defaults, type Rules };
type Layer = "F.Cu" | "B.Cu";
// A via changes the layer for the next leg. Both terminals must be front pads.
export type Stroke = Readonly<{
  from: string; to: string;
  bends: ReadonlyArray<{ at: readonly [string, string]; via?: boolean }>;
}>;
type Point = { at: XY; via?: boolean };
const mm = (p: XY) => [nmToMm(nm(p[0])), nmToMm(nm(p[1]))] as const;
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (data: unknown) => sha256(encode(JSON.stringify(data)));

function graph(data: Generation) {
  const view = inspectCopper(data.board);
  if (view.limited.size || view.nets.size !== data.compilation.circuit.nets.length)
    throw Error("Incomplete copper inspection");
  return view;
}

function* paths(a: XY, b: XY, step: number): Generator<Point[]> {
  const [x, y] = a, [u, v] = b;
  if (x === u || y === v) yield [];
  else {
    yield [{ at: [x, v] }];
    yield [{ at: [u, y] }];
  }
  for (let n = 1; n <= 8; n++) for (const sign of [-1, 1]) {
    const offset = step * n * sign;
    const h = (sign < 0 ? Math.min(y, v) : Math.max(y, v)) + offset;
    const w = (sign < 0 ? Math.min(x, u) : Math.max(x, u)) + offset;
    if (x !== u) yield [{ at: [x, h] }, { at: [u, h] }];
    if (y !== v) yield [{ at: [w, y] }, { at: [w, v] }];
  }
}

function preserve(old: Generation, next: Generation) {
  const conductors = (g: Generation) => [...g.board.traces, ...g.board.vias];
  const fixed = new Set(conductors(old).map(c => c.uuid));
  const added = conductors(next).filter(c => !fixed.has(c.uuid));
  const bytes = encode(next.pcb.text);
  const decoder = new TextDecoder();
  const untouched: string[] = [];
  let offset = 0;
  for (const item of added) {
    const [start, end] = item.origin.span!;
    if (decoder.decode(bytes.subarray(start - 3, start)) !== "\n  ") throw Error("Unexpected layout");
    untouched.push(decoder.decode(bytes.subarray(offset, start - 3)));
    offset = end;
  }
  untouched.push(decoder.decode(bytes.subarray(offset)));
  if (untouched.join("") !== old.pcb.text) throw Error("Existing board bytes changed");
  return added.map(c => c.uuid!);
}

export async function route(ticket: Request, previous: Previous, options: {
  rules?: Rules; stroke?: Stroke; signal?: AbortSignal;
} = {}) {
  ticket = request(ticket.project, ticket.epoch, ticket.sequence);
  const { signal } = options;
  signal?.throwIfAborted();
  const rules = structuredClone(options.rules === undefined ? defaults : options.rules);
  const r = resolveRules(rules);
  const stroke = structuredClone(options.stroke);
  const prior = structuredClone(previous);
  const replay = await updateBoard(ticket, prior.circuit, prior);
  if (!replay.ok) throw Error(replay.diagnostics[0].message);
  const original = replay.snapshot.data;
  let current = original;
  const blockers = new Set<string>();
  let attempts = 0;
  async function connect(from: string, to: string, bends?: Point[]) {
    const pads = current.board.footprints.flatMap(f => f.pads.map(p => ({ key: f.ref + "." + p.pin, p })));
    const pad = (key: string) => pads.find(p => p.key === key)?.p;
    const a = pad(from), b = pad(to);
    if (!a || !b || !a.net || a.net !== b.net || a === b) throw Error("Expected distinct pads on one net");
    const net = current.compilation.circuit.nets.find(n => "/" + n.name === a.net)!.id;
    const view = graph(current).nets.get(a.net)!;
    if (view.path(a.id!, b.id!)) throw Error("Pads already connected");
    const start: XY = [a.centre.x, a.centre.y], end: XY = [b.centre.x, b.centre.y];
    const { blocker } = obstacles(current.board, r);
    const candidates = bends ? [bends] : paths(start, end, r.width + r.clearance);
    for (const points of candidates) {
      signal?.throwIfAborted();
      if (++attempts > 1024) throw Error("Routing search budget exceeded");
      let layer: Layer = "F.Cu", last = start;
      const segments = [...current.layout.segments], vias = [...current.layout.vias];
      const proposed = [];
      let failed = false;
      for (const point of [...points, { at: end }]) {
        const { at } = point;
        if ((at[0] === last[0]) === (at[1] === last[1])) throw Error("Non-orthogonal or empty leg");
        const track = box("track:new", a.net, layer, last, at, r.width);
        proposed.push(track);
        const hit = blocker(track);
        if (hit) { blockers.add(hit.id); failed = true; break; }
        const id = "route-" + (await hash([net, layer, last, at, r.width])).slice(0, 24);
        segments.push({ id, net, layer, start: mm(last), end: mm(at), width: rules.width });
        if (point.via) {
          const via = box("via:new", a.net, "*", at, at, r.via);
          const obstacle = blocker(via) ?? proposed.find(c => conflict(c, via, r.clearance));
          if (obstacle) { blockers.add(obstacle.id); failed = true; break; }
          proposed.push(via);
          vias.push({ id: "via-" + (await hash([net, at, r.via, r.drill])).slice(0, 24),
            net, at: mm(at), diameter: rules.via, drill: rules.drill });
          layer = layer === "F.Cu" ? "B.Cu" : "F.Cu";
        }
        last = at;
      }
      if (failed) continue;
      if (layer !== "F.Cu") throw Error("Return to the front before the destination");
      const layout: Layout = { ...current.layout, segments, vias };
      const result = await generateBoard(ticket, prior.circuit, layout);
      if (!result.ok) throw Error(result.diagnostics[0].message);
      const g = result.snapshot.data;
      if (!graph(g).nets.get(a.net)?.path(a.id!, b.id!)) throw Error("Route failed independent contact check");
      current = g;
      return;
    }
    throw Error("No clear path for " + from + " to " + to + " blocked by " + [...blockers].join(", "));
  }
  obstacles(current.board, r);
  if (stroke !== undefined) {
    if (!Array.isArray(stroke.bends) || stroke.bends.length > 32 ||
        Object.keys(stroke).sort().join() !== "bends,from,to") throw Error("Invalid stroke");
    await connect(stroke.from, stroke.to, stroke.bends.map(b => {
      if (!Array.isArray(b.at) || b.at.length !== 2 || Object.keys(b).some(k => !["via", "at"].includes(k)) ||
          (b.via !== undefined && typeof b.via !== "boolean")) throw Error("Invalid bend");
      return { at: [mmToNm(b.at[0]), mmToNm(b.at[1])], via: b.via === true };
    }));
  } else {
    for (let count = 0; ; count++) {
      signal?.throwIfAborted();
      const open = [...graph(current).nets.values()].find(n => n.groups.length > 1);
      if (!open) break;
      if (count >= 64) throw Error("Routing connection budget exceeded");
      const key = (i: number) => {
        const p = open.groups[i]![0]!;
        return p.ref + "." + p.pin;
      };
      await connect(key(0), key(1));
    }
  }
  obstacles(current.board, r);
  const added = preserve(original, current);
  const incomplete = [...graph(current).nets.values()].filter(n => n.islands.length !== 1).map(n => n.name);
  const provenance = { version: 1, previous: prior.receipt.revision, source: prior.receipt.outputHash,
    input: current.receipt.revision, output: current.receipt.outputHash, rules, stroke: stroke ?? null, added };
  const digest = await hash(provenance);
  signal?.throwIfAborted();
  return { candidate: current, provenance, digest, incomplete, attempts, blockers: [...blockers], approved: false as const };
}
