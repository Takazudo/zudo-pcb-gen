import { digest, objectId, projectId, request, revision, sameRevision, sourceId } from "../contracts/index.ts";
import { readAssembly } from "./assembly.ts";
import { check, encode, fields, freeze, id, list, match, parse, scope, unique } from "./check.ts";
import { plain, readView } from "./validate.ts";
import type { InspectionBoard, InspectionView } from "./inspection-types.ts";

export const viewLimit = 12 * 1024 * 1024;
export async function checksum(bytes: Uint8Array) {
  const result = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return digest(Array.from(new Uint8Array(result), n => n.toString(16).padStart(2,"0")).join(""));
}
const label = (s: unknown) => match(s, /^[^\x00-\x1f\x7f]{0,160}$/u);
const token = (s: unknown) => match(s, /^[A-Za-z0-9*_.-]{1,48}$/);
function number(n: unknown, min = -2e9, max = 2e9) {
  check(typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max, "Invalid measurement");
  return n;
}
const point = (p: unknown) => list(p, 2, n => number(n), 2);
const dimension = (n: unknown) => number(n, 1, 1e9);
const angle = (n: unknown) => number(n, 0, 359999999);
const layers = (v: unknown) => unique(list(v, 64, token, 1), "layer");
function drill(v: unknown) {
  if (v === null) return;
  const d = fields(v, "width height offset");
  dimension(d.width);
  dimension(d.height);
  if (d.offset !== null) point(d.offset);
}

// Validate the physical inventory independently of the conversion path.
// Neither repeated labels nor coincident positions are object identities.
export function inspectionBoard(input: unknown): InspectionBoard {
  const b = fields(input, "id thickness warnings correspondence nets footprints parts traces vias zones outlines silk");
  const board = scope(b.id);
  if (b.thickness !== null) dimension(b.thickness);
  unique(list(b.warnings, 64, token), "warning");
  const ids = new Set<string>();
  function key(value: unknown) {
    const name = objectId(value as string);
    check(name.startsWith(board + ":") && !ids.has(name), "Invalid or duplicate board identity");
    ids.add(name);
    return name;
  }
  const signals = new Set<string>();
  unique(list(b.nets, 4096, v => {
    const n = fields(v, "id name");
    signals.add(key(n.id));
    check(label(n.name).trim(), "Empty net name");
    return n.name as string;
  }), "net name");
  function net(n: unknown) {
    check(typeof n === "string" && (!n || signals.has(n)), "Unknown board net");
    return n;
  }
  let padBudget = 4096, vertexBudget = 200000, pinBudget = 2048;
  const terminals = new Map<string, Map<string, { net: string; pads: Set<string> }>>();
  const references = new Set<string>();
  let placeholder = false;
  list(b.footprints, 1024, v => {
    const f = fields(v, "id ref value layer at angle mechanical placeholder pads");
    const owner = key(f.id);
    const ref = label(f.ref);
    label(f.value);
    check(f.layer === "F.Cu" || f.layer === "B.Cu", "Invalid footprint side");
    point(f.at);
    angle(f.angle);
    const numbers = new Map<string, { net: string; pads: Set<string> }>();
    const holes = list(f.pads, padBudget, entry => {
      --padBudget;
      const p = fields(entry, "id number net type shape layers at angle width height drill ratio");
      const pad = key(p.id), pin = label(p.number), signal = net(p.net);
      token(p.type);
      token(p.shape);
      layers(p.layers);
      point(p.at);
      angle(p.angle);
      dimension(p.width);
      dimension(p.height);
      drill(p.drill);
      if (p.ratio !== null) match(p.ratio, /^(?:0|0?\.(?:[0-4]\d*|50*))$/);
      if (p.type === "np_thru_hole") {
        check(!signal && p.drill, "Invalid non-plated hole");
        return !pin;
      }
      if ((p.layers as string[]).some(l => l.endsWith(".Cu")) && pin) {
        const row = numbers.get(pin) ?? { net: signal, pads: new Set<string>() };
        check(row.net === signal, "Conflicting pad nets");
        row.pads.add(pad);
        numbers.set(pin, row);
      }
      return false;
    });
    check(f.mechanical === (!!holes.length && holes.every(Boolean)), "Invalid mechanical classification");
    check(typeof f.placeholder === "boolean", "Missing mounting evidence");
    if (f.placeholder) {
      check(f.mechanical && ref === "REF**" && !references.has(ref) &&
        /:footprint:board:[a-f0-9-]{36}$/.test(owner), "Invalid mounting placeholder");
      placeholder = true;
    } else {
      check(!placeholder || ref !== "REF**", "Ambiguous mounting reference");
      check(ref.trim() && !references.has(ref), "Ambiguous electrical reference");
      references.add(ref);
    }
    if (numbers.size) terminals.set(owner, numbers);
  });
  const linked = b.correspondence === "terminal-match";
  check(linked || b.correspondence === "board-only", "Invalid correspondence");
  list(b.parts, linked ? 512 : 0, v => {
    const part = fields(v, "id footprint pins");
    key(part.id);
    const remaining = terminals.get(part.footprint as string);
    check(remaining, "Missing electrical footprint");
    terminals.delete(part.footprint as string);
    list(part.pins, pinBudget, entry => {
      const pin = fields(entry, "id number occurrences net pads");
      const contact = remaining.get(label(pin.number));
      check(contact && contact.net && contact.net === pin.net, "Unverified contact net");
      remaining.delete(pin.number as string);
      const occurrences = list(pin.occurrences, pinBudget, key, 1);
      pinBudget -= occurrences.length;
      check(pin.id === occurrences[0], "Wrong logical pin");
      list(pin.pads, contact.pads.size, p => check(contact.pads.delete(p as string), "Wrong physical pad"), 1);
      check(!contact.pads.size, "Missing physical pad");
    }, 1);
    check(!remaining.size, "Missing schematic contact");
  }, linked ? 1 : 0);
  if (linked) check(!terminals.size, "Unmapped board contacts");
  list(b.traces, 16000, v => {
    const t = fields(v, "id net layer start mid end width");
    key(t.id); net(t.net); token(t.layer); dimension(t.width);
    point(t.start); point(t.end);
    if (t.mid !== null) point(t.mid);
  });
  list(b.vias, 4096, v => {
    const via = fields(v, "id net at layers diameter drill type");
    key(via.id); net(via.net); point(via.at); layers(via.layers);
    dimension(via.diameter); drill(via.drill); token(via.type);
  });
  const points = (row: unknown) => list(row, vertexBudget, p => { --vertexBudget; point(p); }, 1);
  list(b.zones, 1024, v => {
    const zone = fields(v, "id net layers keepout outlines fills");
    key(zone.id); net(zone.net); layers(zone.layers);
    check(typeof zone.keepout === "boolean", "Invalid keepout");
    list(zone.outlines, 4096, points);
    list(zone.fills, 4096, row => {
      const fill = fields(row, "layer points");
      token(fill.layer); points(fill.points);
    });
  });
  list(b.silk, 4096, v => {
    const mark = fields(v,"layer width points solid");
    check(mark.layer === "B.SilkS" || mark.layer === "F.SilkS", "Invalid silk layer");
    const count = points(mark.points).length;
    check(typeof mark.solid === "boolean" && count >= (mark.solid ? 3 : 2), "Invalid silk geometry");
    number(mark.width, mark.solid ? 0 : 1, 1e9);
  });
  list(b.outlines, 4096, v => {
    const edge = fields(v, "id kind points");
    key(edge.id); token(edge.kind); points(edge.points);
  });
  check([b.outlines,b.footprints,b.traces,b.vias,b.zones].some(a => (a as unknown[]).length), "Empty board");
  return input as InspectionBoard;
}

export function checkAssembly(boards: InspectionBoard[], assembly: InspectionView["assembly"]) {
  unique(boards.map(b => b.id), "board");
  if (!assembly) return;
  check(assembly.instances.length <= 12, "Too many inspection occurrences");
  check(!assembly.pairs.length, "Inspection cannot prove cross-board connections");
  let budget = 24000, silkBudget = 50000;
  for (const row of assembly.instances) {
    const board = boards.find(b => b.id === row.design);
    check(board, "Unknown assembly board");
    if (row.transform) {
      // Wireframes repeat holes and edges on both faces, but draw
      // artwork and non-mechanical anchors on their own side only.
      const planes = board.thickness === null ? 1 : 2;
      budget -= planes * board.outlines.reduce((n,o) => n + o.points.length,0);
      for (const f of board.footprints) budget -= f.mechanical ? planes * f.pads.length : 1;
      for (const mark of board.silk) silkBudget -= mark.points.length;
      check(budget >= 0 && silkBudget >= 0, "Too much assembly geometry");
    }
  }
}

// Hash compact JSON in producer field order. A checksum detects accidental
// mixing or truncation. Hosts still pin trusted bytes independently.
export async function readPortable(input: unknown) {
  if (typeof input === "string" || input instanceof Uint8Array) {
    check(input.length <= 32*1024*1024, "Oversized view");
    input = parse(input);
  }
  plain(input);
  if ((input as {version?:unknown} | null)?.version !== 3) return readView(input);
  const bytes = encode(input);
  check(bytes.length <= viewLimit, "Oversized inspection view");
  const copy = JSON.parse(new TextDecoder().decode(bytes)) as InspectionView;
  fields(copy, "version revision origins boards assembly hash");
  const {hash, ...data} = copy;
  const r = fields(copy.revision, "project epoch sequence manifest");
  const ticket = request(projectId(id(r.project)), r.epoch as number, r.sequence as number);
  const boards = list(copy.boards, 6, inspectionBoard, 1);
  checkAssembly(boards, copy.assembly === null ? null : readAssembly(copy.assembly, false));
  check(Array.isArray(copy.origins) && copy.origins.length <= 19, "Invalid resource inventory");
  for (const row of copy.assembly?.instances ?? []) {
    if (row.transform !== null) fields(row.transform, "origin translation rotation");
  }
  const required = new Map([["manifest","inspection"]]);
  for (const b of boards) {
    const prepared = copy.origins.some(o => o.source === "prepared:" + b.id);
    if (prepared) {
      check(b.correspondence === "board-only", "Prepared boards carry no schematic proof");
      required.set("prepared:" + b.id, "prepared");
    } else {
      required.set("board:" + b.id, "pcb");
      if (b.correspondence === "terminal-match") {
        required.set("sheet:" + b.id, "schematic");
        required.set("export:" + b.id, "netlist");
      }
    }
  }
  list(copy.origins, required.size, v => {
    const o = fields(v, "source hash format formatVersion");
    const source = sourceId(o.source as string);
    check(required.get(source) === o.format && required.delete(source), "Wrong resource inventory");
    const supported = new Map([
      ["inspection",["3"]], ["prepared",["1"]], ["netlist",["E"]],
      ["pcb",["20240108","20241229","20260206"]], ["schematic",["20231120","20250114","20260306"]],
    ]);
    check(supported.get(o.format as string)?.includes(token(o.formatVersion)), "Unsupported source version");
    digest(o.hash as string);
  }, required.size);
  check(sameRevision(await revision(ticket, copy.origins), copy.revision), "Wrong source revision");
  check(hash === await checksum(encode(data)), "Inconsistent inspection data");
  return freeze(copy);
}
