import { mmToNm, nm, type Nm, type ObjectId } from "../contracts/index.ts";
import { intersects } from "../connectivity/geometry.ts";
import { byId, check, fields } from "./check.ts";
import { surface, type Geometry } from "./physical.ts";

// Checks that an author asks for. There is no default distance and no result
// states that a board can be made.
export type Notices = { spacing?: Nm; looseCopper?: true; viaInPad?: true };
export type Notice = { state: string; object: string; peer?: ObjectId };

const maxPairs = 256;

export function readNotices(input: unknown, path: string, author: boolean): Notices {
  const n = fields(input, "", "spacing looseCopper viaInPad", path);
  check(Object.keys(n).length, path + " — Expected at least one of spacing, looseCopper, viaInPad");
  const result: Notices = {};
  if (n.spacing !== undefined) {
    let value: number;
    try { value = author ? mmToNm(n.spacing as string) : nm(n.spacing as number); }
    catch { value = 0; }
    check(value > 0 && value <= 10_000_000, path + ".spacing — Expected " +
      (author ? "a decimal mm string above 0 and up to 10" : "nanometres above 0 and up to 10 mm"));
    result.spacing = nm(value);
  }
  for (const key of ["looseCopper", "viaInPad"] as const) {
    if (n[key] === undefined) continue;
    check(n[key] === true, path + "." + key + " — Expected true. Omit it to skip this check");
    result[key] = true;
  }
  return result;
}

// Runs on the validated contact graph, so touching copper of two nets has
// already been refused. Vias span both layers and pads are on F.Cu.
export function notices(board: Geometry, graph: { id: ObjectId; neighbors: ObjectId[] }[], wanted: Notices) {
  const found: Notice[] = [];
  const items = board.copper.map(c => ({ ...surface(c), c })).sort((a, b) => byId(a.c, b.c));
  const { spacing } = wanted;
  if (spacing !== undefined) {
    let pairs = 0;
    for (const [i, a] of items.entries()) for (const b of items.slice(i + 1)) {
      if (a.c.net === b.c.net || a.layer && b.layer && a.layer !== b.layer) continue;
      if (intersects(a.shape, b.shape, spacing) && ++pairs <= maxPairs)
        found.push({ state: "near", object: a.c.id, peer: b.c.id });
    }
    if (pairs > maxPairs) found.push({ state: "more-near", object: "board:" + board.id });
  }
  if (wanted.looseCopper) {
    const links = new Map(graph.map(g => [g.id, g.neighbors]));
    const pads = new Set(board.copper.filter(c => c.kind === "pad").map(c => c.id));
    const seen = new Set<ObjectId>();
    for (const { c } of items) {
      if (seen.has(c.id)) continue;
      const island = new Set([c.id]);
      for (const id of island) for (const next of links.get(id)!) island.add(next);
      for (const id of island) seen.add(id);
      if (![...island].some(id => pads.has(id))) found.push({ state: "loose", object: c.id });
    }
  }
  if (wanted.viaInPad) for (const via of items) {
    if (!via.bore) continue;
    for (const pad of items)
      if (pad.c.kind === "pad" && intersects(via.bore, pad.shape))
        found.push({ state: "via-in-pad", object: via.c.id, peer: pad.c.id });
  }
  return found;
}
