import { clockwise, digest, netName, nm, objectId, projectId, request } from "../contracts/index.ts";
import { geometry as checkGeometry, type Plan } from "../board-generator/layout.ts";
import { readAssembly, readLink, vector } from "./assembly.ts";
import { check, fields, freeze, id, list, lookup, match, member, parse, ref, scope, unique } from "./check.ts";
import { localLabels, networks, type Net, type Part } from "./compose.ts";
import { padId, placeholder, type BoardEntry, type Copper, type Geometry, type XY } from "./physical.ts";
import { sheet } from "./read.ts";
import { derive, type CircuitIntent, type View } from "./view.ts";
import { readNotices } from "./notices.ts";

const signal = (v: unknown) => match(v, netName);
function part(v: unknown): Part {
  const p = fields(v, "id circuit board ref value kind symbol land footprint pins");
  const key = objectId(member(p.id));
  const symbol = id(p.symbol);
  const kind = p.kind;
  check(kind === "testpoint" || kind === "resistor" || kind === "capacitor", "Unsupported component");
  const count = kind === "testpoint" ? 1 : 2;
  const pins = list(p.pins, count, input => {
    const pin = fields(input, "id number net source signal");
    const local = id(String(pin.id).split(":").at(-1));
    check(pin.id === "pin:" + key + ":" + symbol + ":" + local, "Invalid pin identity");
    const source = member(pin.source);
    check(source.split(":")[0] === key.split(":")[0], "Invalid scoped source");
    return { id: objectId(pin.id), number: match(pin.number, /^[12]$/), source, net: objectId(pin.net as string) };
  }, count);
  check(pins.map(p => p.number).sort().join("") === (count === 1 ? "1" : "12"), "Invalid pin numbers");
  unique(pins.map(pin => pin.net), "pin assignment");
  const board = p.board === null ? null : scope(p.board);
  const footprint = match(p.footprint, /^[A-Za-z][A-Za-z0-9_-]{0,47}:[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/);
  const allowed = {
    testpoint: ["TestPad"], resistor: ["R_Wide","R_Narrow"], capacitor: ["C_Narrow"],
  };
  if (board) check(allowed[kind].some(name => footprint === "ZudoSynthetic:" + name), "Unsupported footprint");
  return { id: key, circuit: id(p.circuit), board, ref: ref(p.ref), kind, symbol, land: id(p.land), footprint,
    value: match(p.value, /^[A-Za-z0-9][A-Za-z0-9_+.%/-]{0,15}$/), pins };
}

function dimension(input: unknown) {
  const n = nm(input as number);
  check(n > 0 && n <= 1e9, "Invalid dimension");
  return n;
}
function point(input: unknown): XY {
  const [x,y] = list(input, 2, v => nm(v as number), 2);
  check(Math.abs(x!) <= 1e9 && Math.abs(y!) <= 1e9, "Invalid coordinate");
  return [x!,y!];
}
function angle(input: unknown) {
  check(typeof input === "number" && [0,90000000,180000000,270000000].includes(input), "Invalid angle");
  return input;
}

// The portable v1 allowlist pins front-side geometry independently of
// generator UUIDs. Distances in nm follow compiler/footprints.ts.
const artwork = new Map<string, readonly [number,number,number]>([
  ["ZudoSynthetic:TestPad", [0,1500000,1500000]],
  ["ZudoSynthetic:R_Wide", [1500000,1000000,1500000]],
  ["ZudoSynthetic:R_Narrow", [1000000,800000,1000000]],
  ["ZudoSynthetic:C_Narrow", [1000000,800000,1200000]],
] as const);

function geometry(input: unknown, parts: Part[], nets: Net[]): Geometry {
  const b = fields(input, "id start end thickness names models copper graph nets modelStatus");
  const design = scope(b.id);
  const local = parts.filter(p => p.board === design);
  const signals = nets.filter(n => n.board === design);
  check(local.length && local.length <= 32 && signals.length <= 32, "Invalid board size");
  unique(local.map(p => p.ref), "local reference");
  const labels = localLabels(signals);
  const names = list(b.names, signals.length, v => {
    const n = fields(v, "id name");
    const key = lookup(signals, objectId(n.id as string)).id;
    check(labels.get(key) === n.name, "Wrong local net label");
    return { id: key, name: signal(n.name) };
  }, signals.length);
  unique(names.map(n => n.id), "net ID");
  unique(names.map(n => n.name), "local label");
  const start = point(b.start), end = point(b.end);
  check(start[0] < end[0] && start[1] < end[1], "Invalid outline");
  const models = list(b.models, local.length, v => {
    const m = fields(v, "part at angle size state");
    const part = lookup(local, objectId(m.part as string)).id;
    const size = vector(m.size, false);
    const state = m.state;
    check(state === "envelope" || state === "mismatch" || state === "missing", "Unknown model status");
    check(size.every((n,i) => n > 0 && n <= 1e8 && (state === "envelope" || n === placeholder[i])), "Invalid body");
    return { part, at: point(m.at), size, angle: angle(m.angle), state } as const;
  }, local.length);
  unique(models.map(m => m.part), "body");
  const pins = local.flatMap(p => p.pins);
  const mapped = new Set<string>(), routes: string[] = [];
  const copper = list(b.copper, 1024+pins.length, (value): Copper => {
    const c = fields(value, "kind id net", "at width height shape pin angle start end layer diameter drill");
    const key = objectId(c.id as string);
    const net = lookup(signals, objectId(c.net as string)).id;
    if (c.kind === "pad") {
      const pin = lookup(pins, objectId(c.pin as string));
      const p = local.find(p => p.pins.includes(pin))!;
      check(key === padId(p, pin.number) && pin.net === net && !mapped.has(pin.id), "Incorrect pad binding");
      mapped.add(pin.id);
      const body = models.find(m => m.part === p.id)!;
      const at = point(c.at), width = dimension(c.width), height = dimension(c.height);
      const shape = p.kind === "testpoint" ? "circle" : "rect";
      check(c.shape === shape && (shape !== "circle" || width === height) && angle(c.angle) === body.angle,
        "Invalid pad geometry");
      return { kind: "pad", id: key, net, at, width, height, shape, angle: body.angle, pin: pin.id };
    }
    const route = id(key.split(":").at(-1));
    routes.push(route);
    if (c.kind === "track") {
      const start = point(c.start), end = point(c.end);
      check(key === "board:" + design + ":segment:" + route && (c.layer === "F.Cu" || c.layer === "B.Cu") &&
        (start[0] === end[0]) !== (start[1] === end[1]), "Invalid track");
      return { kind: "track", id: key, net, start, end, layer: c.layer, width: dimension(c.width) };
    }
    const drill = dimension(c.drill), diameter = dimension(c.diameter);
    check(c.kind === "via" && key === "board:" + design + ":via:" + route && drill < diameter, "Invalid via");
    return { kind: "via", id: key, net, at: point(c.at), drill, diameter };
  });
  unique(routes, "route");
  check(mapped.size === pins.length, "Missing pad");
  const board = { id: design, thickness: dimension(b.thickness), start, end, models, names, copper };
  checkEnvelopes(board,local);
  return board;
}

function readInventory(input: unknown, parts: Part[]): BoardEntry[] {
  const local = parts.filter(p => p.board);
  const inventory = list(input,local.length,input => {
    const row = fields(input,"board part ref value footprint terminals");
    const p = lookup(local,objectId(row.part as string));
    check(p.board && row.board === p.board && row.ref === p.ref && row.value === p.value && row.footprint === p.footprint,
      "Board component evidence disagrees with " + p.id);
    const terminals = list(row.terminals,p.pins.length,v => {
      const t = fields(v,"pin number net");
      const pin = lookup(p.pins,objectId(t.pin as string));
      check(t.number === pin.number && t.net === pin.net, "Terminal evidence disagrees with " + pin.id);
      return { pin: pin.id, number: pin.number, net: pin.net };
    },p.pins.length);
    unique(terminals.map(t => t.pin),"board terminal");
    return { board:p.board, part:p.id, ref:p.ref, value:p.value, footprint:p.footprint, terminals };
  },local.length);
  unique(inventory.map(row => row.part),"board component");
  return inventory;
}

// Reuse the generator's exact v1 envelope policy on the already decoded
// display primitives. Connectivity alone cannot establish valid geometry.
function checkEnvelopes(board: Geometry, local: Part[]) {
  const point = ([x,y]: XY) => ({ frame:"board" as const, x,y });
  const plan: Plan = {
    start:point(board.start), end:point(board.end), thickness:board.thickness,
    placements:new Map(board.models.map(m => [m.part,{ at:point(m.at), angle:clockwise(m.angle) }])),
    segments:[], vias:[],
  };
  for (const c of board.copper) {
    if (c.kind === "track") plan.segments.push({ ...c, start:point(c.start), end:point(c.end) });
    if (c.kind === "via") plan.vias.push({ ...c, at:point(c.at) });
  }
  const pad = checkGeometry(plan);
  for (const c of board.copper) {
    if (c.kind !== "pad") continue;
    const part = local.find(p => p.pins.some(pin => pin.id === c.pin))!;
    const pin = lookup(part.pins,c.pin);
    const [offset,width,height] = artwork.get(part.footprint)!;
    check(c.width === width && c.height === height,"Invalid synthetic land size");
    const centre = pad(c.id,c.net,part.id,
      { frame:"local", x:nm(pin.number === "1" ? -offset : offset), y:nm(0) },c.width,c.height);
    check(c.at[0] === centre.x && c.at[1] === centre.y,"Incorrect synthetic land position");
  }
}

// Accept parsed JSON as well as UTF-8 or text. Never stringify a caller's
// methods, invoke getters, or let JSON coercion silently remove fields.
export function plain(input: unknown) {
  let budget = 2_000_000;
  function visit(v: unknown, depth: number) {
    check(--budget >= 0 && depth < 24, "View too large");
    if (v === null || typeof v === "boolean" || Number.isSafeInteger(v)) return;
    if (typeof v === "string") { check(v.length <= 160, "Oversized field"); return; }
    check(v && typeof v === "object", "Expected JSON data");
    const array = Array.isArray(v);
    check(Object.getPrototypeOf(v) === (array ? Array.prototype : Object.prototype), "Expected plain JSON");
    const keys = Reflect.ownKeys(v);
    if (array) check(keys.length === v.length + 1, "Sparse array");
    for (const key of keys) {
      if (array && key === "length") continue;
      const field = Object.getOwnPropertyDescriptor(v,key)!;
      check(typeof key === "string" && field.enumerable && "value" in field, "Expected JSON field");
      visit(field.value, depth+1);
    }
  }
  visit(input,0);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key,value]) => Object.hasOwn(b,key) && same(value,(b as Record<string,unknown>)[key]));
}

export function readView(input: unknown): View {
  if (typeof input === "string" || input instanceof Uint8Array) {
    check(input.length <= 32*1024*1024, "Oversized view");
    input = parse(input);
  }
  plain(input);
  const v = fields(input, "version revision parts symbols signals nets sheets inventory boards ports links assembly objects reverse diagnostics", "circuits notices");
  check(v.version === 1 || v.version === 2, "Unsupported view version");
  const circuits = v.version === 2 ? list(v.circuits, 32, (value): CircuitIntent => {
    const c = fields(value, "id version unresolved");
    check(c.version === "1" || c.version === "2", "Invalid circuit version");
    return { id: id(c.id), version: c.version, unresolved: list(c.unresolved, 32, id) };
  }, 1) : undefined;
  const r = fields(v.revision, "project epoch sequence manifest");
  const revision = { ...request(projectId(id(r.project)),r.epoch as number,r.sequence as number),
    manifest: digest(r.manifest as string) };
  const parts = list(v.parts, 256, part, 1);
  unique(parts.map(p => p.id), "component");
  const ports = list(v.ports, 256, input => {
    const port = fields(input, "id pin board");
    const key = member(port.id);
    const pin = objectId(port.pin as string);
    const part = parts.find(p => p.pins.some(c => c.id === pin));
    check(part && part.kind === "testpoint" && part.board === port.board &&
      part.id.split(":")[0] === key.split(":")[0], "Invalid boundary port");
    return { id: key, pin, board: scope(port.board) };
  });
  const links = list(v.links, 128, input => {
    const { id, from, to } = fields(input, "id from to state");
    return readLink({ id, from, to });
  });
  const assembly = v.assembly === null ? null : readAssembly(v.assembly, false);
  const expected = networks(parts, ports, links);
  const nets = list(v.nets, expected.length, input => {
    const n = fields(input, "id name board sources", circuits ? "status" : "");
    const row = lookup(expected, objectId(n.id as string));
    const pins = parts.flatMap(p => p.pins.filter(pin => pin.net === row.id));
    check(row.board === null || (pins.length >= 2 && pins.length <= 64), "Invalid terminal count");
    return { ...row, name: signal(n.name) };
  }, expected.length);
  unique(nets.map(n => n.id), "net");
  const inventory = readInventory(v.inventory,parts);
  const boards = list(v.boards, 16, b => geometry(b,parts,nets));
  for (const p of parts) {
    if (p.board) lookup(boards,p.board);
    for (const pin of p.pins) {
      const net = lookup(nets,pin.net);
      check(net.board === p.board && net.sources.includes(pin.source), "Wrong net scope");
    }
  }
  const sheets = list(v.sheets, 65, (input,index) => {
    const { id, title, parts } = fields(input, "id title parts width height placements wires");
    return sheet({ id, title, parts },index);
  }, 1);
  check(parts.every(p => sheets.some(s => s.parts.includes(p.id))), "Hidden occurrence");
  const view = derive({ revision, parts, nets, ports, links, inventory, boards, assembly, sheets,
    notices: v.notices === undefined ? undefined : readNotices(v.notices, "$.notices", false) }, circuits);
  check(same(view,input), "Inconsistent view data or indices");
  return freeze(view);
}
