import { nm, objectId, type Nm, type ObjectId } from "../contracts/index.ts";
import { generated, pairBoard, compareParts } from "../schematic-layout/source.ts";
import { inspectCopper } from "../connectivity/index.ts";
import { contact, disk, rounded, trace } from "../connectivity/geometry.ts";
import { readScene } from "../scene/index.ts";
import type { Generation } from "../board-generator/index.ts";
import type { Part } from "./compose.ts";
import type { Project } from "./read.ts";
import type { Vector } from "./assembly.ts";
import { byId, check, lookup } from "./check.ts";

export type XY = [Nm, Nm];
type Common = { id: ObjectId; net: ObjectId };
export type Copper = Common & (
  | { kind: "pad"; at: XY; width: Nm; height: Nm; angle: number; shape: "circle" | "rect"; pin: ObjectId }
  | { kind: "track"; start: XY; end: XY; width: Nm; layer: "F.Cu" | "B.Cu" }
  | { kind: "via"; at: XY; diameter: Nm; drill: Nm }
);
export type Body = {
  part: ObjectId; at: XY; angle: number; size: Vector; state: "missing" | "mismatch" | "envelope";
};
export type Geometry = {
  id: string; start: XY; end: XY; thickness: Nm; models: Body[]; copper: Copper[];
  names: { id: ObjectId; name: string }[];
};
export type BoardEntry = {
  board: string; part: ObjectId; ref: string; value: string; footprint: string;
  terminals: { pin: ObjectId; number: string; net: ObjectId }[];
};

export const padId = (part: Part, number: string) =>
  objectId("pad:" + part.board + ":" + part.id + ":" + part.land + ":" + number);
const xy = (p: { x: Nm; y: Nm }): XY => [p.x,p.y];
export const placeholder = [nm(1200000),nm(800000),nm(600000)] as const;

export async function physical(project: Project, id: string, generation: Generation,
  reverse: Map<string,ObjectId>, parts: Part[]) {
  const { board, compilation, identities, pcb, receipt } = generation;
  const sheet = generated(compilation.circuit);
  const pairing = pairBoard(sheet, board, "local");
  const comparison = compareParts({ sheet, revision: receipt.revision }, { board, revision: pcb.evidence.input });
  check(comparison.state === "Matched", "Board correspondence " + comparison.state);
  const inspection = inspectCopper(board);
  check(!inspection.warnings.length && !inspection.limited.size, "Incomplete copper inspection");
  const scene = await readScene(new TextEncoder().encode(pcb.text));
  const [start,end] = board.outlines[0]!.points.map(xy);
  check(start && end && board.thickness && scene.thickness === board.thickness/1e6 &&
    [...start,...end].every((n,i) => scene.bounds[i] === n/1e6), "Inconsistent scene dimensions");
  const names = sheet.nets.map(n => ({ id: reverse.get(n.id)!, name: n.name })).sort(byId);
  const net = (name: string) => names.find(n => "/" + n.name === name)!.id;
  const copper: Copper[] = [];
  const models: Body[] = [];
  const inventory: BoardEntry[] = [];
  const physicalIds = new Map<string,ObjectId>();
  for (const symbol of sheet.parts) {
    const part = lookup(parts, reverse.get(symbol.id)!);
    const fp = board.footprints.find(f => f.uuid === identities.get(objectId("footprint:" + symbol.id)))!;
    const model = scene.models.find(m => m.ref === fp.ref);
    check(model && model.anchor[0] === fp.anchor.x/1e6 && model.anchor[1] === fp.anchor.y/1e6,
      "Missing or inconsistent scene footprint");
    const supplied = project.models.find(m => m.part === part.id);
    const state = !supplied ? "missing" : supplied.library !== fp.library ? "mismatch" : "envelope";
    models.push({ part: part.id, at: xy(fp.anchor), angle: fp.angle, state,
      size: state === "envelope" ? supplied!.size : placeholder });
    // Preserve readback metadata separately from display values. Neither
    // UUIDs nor source paths are portable proof of correspondence.
    check(fp.ref && fp.value, "Incomplete footprint evidence");
    const terminals: BoardEntry["terminals"] = [];
    inventory.push({ board: id, part: part.id, ref: fp.ref, value: fp.value, footprint: fp.library, terminals });
    for (const contact of symbol.pins) {
      const pin = part.pins.find(p => p.number === contact.number)!;
      const projectedPin = compilation.circuit.connections.find(t => t.id === contact.id)!;
      check(pin.id === "pin:" + part.id + ":" + part.symbol + ":" + projectedPin.pin,
        "Wrong symbol contact in projection");
      const pads = pairing.onBoard(contact);
      check(pads.length === 1 && pin.net === reverse.get(contact.net), "Unrepresentable synthetic pad binding");
      for (const pad of pads) {
        check(pairing.onSheet(pad) === contact && fp.pads.includes(pad) && net(pad.net) === pin.net &&
          (pad.shape === "rect" || pad.shape === "circle"), "Inconsistent physical pad");
        terminals.push({ pin: pin.id, number: pad.pin, net: net(pad.net) });
        const key = padId(part, pin.number);
        physicalIds.set(pad.id!, key);
        copper.push({ kind: "pad", id: key, pin: pin.id, net: pin.net, at: xy(pad.centre),
          width: pad.width, height: pad.height, angle: pad.angle, shape: pad.shape });
      }
    }
  }
  const source = new Map(Array.from(identities, ([key, uuid]) => [uuid,key]));
  for (const t of board.traces) {
    check(t.layer === "F.Cu" || t.layer === "B.Cu", "Unknown trace layer");
    const key = objectId("board:" + id + ":" + source.get(t.uuid!));
    physicalIds.set(t.id!, key);
    copper.push({ kind: "track", id: key, net: net(t.net), layer: t.layer, start: xy(t.start), end: xy(t.end), width: t.width });
  }
  for (const via of board.vias) {
    const key = objectId("board:" + id + ":" + source.get(via.uuid!));
    physicalIds.set(via.id!, key);
    copper.push({ kind: "via", id: key, net: net(via.net), at: xy(via.centre), diameter: via.diameter, drill: via.drill!.width });
  }
  const geometry: Geometry = { id, start, end, thickness: board.thickness,
    names, models, copper: copper.sort(byId) };
  const graph = contacts(geometry);
  for (const n of names) {
    const actual = inspection.nets.get("/" + n.name)!;
    const expected = actual.groups.map(group => group.map(pad => physicalIds.get(pad.id)!).sort().join()).sort();
    check(JSON.stringify(expected) === JSON.stringify(lookup(graph.nets,n.id).groups.map(g => g.join()).sort()),
      "Contact graph disagrees with copper inspection");
  }
  return { geometry, inventory, inspection, pairing, comparison, scene, physicalIds };
}

// Use the connectivity package's exact contact predicate. Rebuild all edges
// on read so serialized groups cannot override the physical geometry.
export function surface(c: Copper) {
  const point = ([x,y]: XY) => ({ frame: "board" as const, x, y });
  if (c.kind === "via") return { shape: disk(point(c.at), c.diameter), bore: disk(point(c.at), c.drill), layer: null };
  if (c.kind === "pad") return { layer: "F.Cu", shape: rounded(point(c.at), c.width, c.height, c.angle,
    c.shape === "circle" ? c.width : 0) };
  const { shape } = trace({ start: point(c.start), end: point(c.end), mid: null, width: c.width } as Parameters<typeof trace>[0]);
  return { shape, layer: c.layer };
}

export function contacts(board: Geometry) {
  const adjacent = new Map(board.copper.map(c => [c.id, [] as ObjectId[]]));
  const objects = board.copper.map(c => ({ ...surface(c), c }));
  let count = 0;
  for (const [i,a] of objects.entries()) {
    const s = a.shape;
    check(s.left > 2*board.start[0] && s.right < 2*board.end[0] &&
      s.top > 2*board.start[1] && s.bottom < 2*board.end[1], "Copper outside outline");
    for (let j = i+1; j < objects.length; j++) {
      const b = objects[j]!;
      if (a.layer && b.layer && a.layer !== b.layer) continue;
      if (!contact(a,b)) continue;
      check(a.c.net === b.c.net, "Cross-net contact");
      check(++count <= 8192, "Contact budget exceeded");
      adjacent.get(a.c.id)!.push(b.c.id);
      adjacent.get(b.c.id)!.push(a.c.id);
    }
  }
  const nets = board.names.map(({ id }) => {
    const seen = new Set<ObjectId>(), groups: ObjectId[][] = [];
    const pads = new Set(board.copper.filter(c => c.net === id && c.kind === "pad").map(c => c.id));
    for (const pad of pads) {
      if (seen.has(pad)) continue;
      const island = new Set([pad]);
      for (const c of island) {
        seen.add(c);
        for (const next of adjacent.get(c)!) island.add(next);
      }
      groups.push([...island].filter(c => pads.has(c)).sort());
    }
    return { id, groups };
  });
  return { nets, graph: Array.from(adjacent, ([id, neighbors]) => ({ id, neighbors })) };
}
