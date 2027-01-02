import { objectId, type ObjectId } from "../contracts/index.ts";
import type { Circuit, Footprint, SymbolDefinition } from "../circuit/index.ts";
import type { Layout } from "../board-generator/index.ts";
import { compareLinks, type Port } from "./assembly.ts";
import { byId, check, encode, fields, list, lookup } from "./check.ts";
import type { Project } from "./read.ts";

export type Pin = { id: ObjectId; number: string; net: ObjectId; source: string };
export type Part = {
  id: ObjectId; circuit: string; board: string | null; ref: string; value: string;
  kind: SymbolDefinition["kind"]; symbol: string; land: string; footprint: string; pins: Pin[];
};
export type Net = { id: ObjectId; board: string | null; name: string; sources: string[] };

export const localNet = (board: string | null, source: string) => objectId("net:" + (board ?? "_") + ":" + source);

// Union only explicit electrical bindings. Separate the resulting logical
// network at board boundaries, requiring a named terminal on both sides.
export function networks(parts: Part[], ports: Port[], links: Project["links"]) {
  const pins = parts.flatMap(p => p.pins);
  const sets = new Map<string, Set<string>>();
  for (const part of parts) for (const pin of part.pins) {
    const key = localNet(part.board, pin.source);
    sets.set(key, new Set([key]));
  }
  const connections = new Map<string, Set<string>>();
  for (const key of sets.keys()) connections.set(key, new Set([key]));
  for (const { from, to } of links) {
    function key(port: string) {
      const p = lookup(ports, port);
      return localNet(p.board, lookup(pins, p.pin).source);
    }
    const left = key(from), right = key(to);
    const a = connections.get(left)!, b = connections.get(right)!;
    check(a !== b, "Cyclic or redundant port binding");
    const merged = new Set([...a, ...b]);
    for (const s of merged) connections.set(s, merged);
    if (lookup(ports, from).board === lookup(ports, to).board) {
      const local = new Set([...sets.get(left)!, ...sets.get(right)!]);
      for (const s of local) sets.set(s, local);
    }
  }
  const groups = new Map<Set<string>, { board: string | null; sources: Set<string> }>();
  const owner = new Map<string, Set<string>>();
  for (const part of parts) for (const pin of part.pins) {
    const key = localNet(part.board, pin.source);
    const group = sets.get(key)!;
    const row = groups.get(group) ?? { board: part.board, sources: new Set<string>() };
    row.sources.add(pin.source);
    groups.set(group, row);
    if (!part.board) continue;
    const graph = connections.get(key)!;
    check(!owner.has(pin.source) || owner.get(pin.source) === graph,
      "Missing explicit boundary link for " + pin.source);
    owner.set(pin.source, graph);
  }
  return [...groups.values()].map(g => {
    const sources = [...g.sources].sort();
    return { id: localNet(g.board, sources[0]!), board: g.board, sources };
  }).sort(byId);
}

export function compose(project: Project) {
  const parts: Part[] = [], ports: Port[] = [];
  const names = new Map<string, string>();
  for (const block of project.blocks) {
    const d = lookup(project.circuits, block.circuit).data;
    if (d.version === "2") {
      check(!block.board && !block.assignments.some(a => a.value) && !block.ports.length,
        "Circuit 2 is logical only. Remove board assignments and physical ports from " + block.id);
    }
    for (const override of [...block.assignments,...block.refs]) lookup(d.components, override.id);
    if (block.board) lookup(project.boards, block.board);
    for (const net of d.nets) names.set(block.id + ":" + net.id, net.name);
    for (const c of d.components) {
      const id = objectId(block.id + ":" + c.id);
      const override = block.assignments.find(o => o.id === c.id);
      const board = override ? override.value : block.board;
      if (board) lookup(project.boards, board);
      const symbol = lookup(d.symbols, c.symbol);
      const pins = d.connections.filter(t => t.component === c.id).map(t => {
        const source = block.id + ":" + t.net;
        return { id: objectId("pin:" + id + ":" + c.symbol + ":" + t.pin),
          number: t.number, net: localNet(board, source), source };
      });
      parts.push({ id, circuit: block.circuit, board, ref: block.refs.find(r => r.id === c.id)?.value ?? c.ref,
        value: c.value, kind: symbol.kind, symbol: c.symbol, land: c.footprint,
        footprint: lookup(d.footprints, c.footprint).libraryId, pins });
    }
    for (const p of block.ports) {
      const part = lookup(parts, block.id + ":" + p.component);
      const pin = lookup(part.pins, "pin:" + part.id + ":" + part.symbol + ":" + p.pin);
      check(part.board && part.kind === "testpoint" && part.footprint === "ZudoSynthetic:TestPad" &&
        pin.source === block.id + ":" + p.net, "Invalid boundary testpoint " + p.id);
      ports.push({ id: block.id + ":" + p.id, pin: pin.id, board: part.board });
    }
  }
  check(parts.length <= 256, "Too many component occurrences");
  for (const model of project.models) check(lookup(parts, model.part).board, "Unassigned model");
  for (const s of project.sheets) for (const id of s.parts) lookup(parts, id);
  compareLinks(ports, project.links, null);
  const nets = networks(parts, ports, project.links).map(n => ({ ...n, name: names.get(n.sources[0]!)! }));
  for (const part of parts) for (const pin of part.pins)
    pin.net = nets.find(n => n.board === part.board && n.sources.includes(pin.source))!.id;
  return { parts, nets, ports };
}
export type Composition = ReturnType<typeof compose>;

// Length prefix disambiguates hyphens. Never truncate or allocate by index.
function projected(source: string) {
  const [block, local] = source.split(":");
  const id = "b" + block!.length + "-" + block + "-" + local;
  check(id.length <= 32, "Circuit v1 projection exceeds 32 characters for " + source);
  return id;
}

export function localLabels(local: Net[]) {
  const used = new Set(local.map(n => n.name));
  let next = 0;
  return new Map([...local].sort(byId).map(n => {
    let name = n.name;
    if (local.filter(other => other.name === name).length > 1) {
      do { name = "N" + next++; } while (used.has(name));
      used.add(name);
    }
    return [n.id, name] as const;
  }));
}

export function projectBoard(project: Project, composition: Composition, board: Project["boards"][number]) {
  const parts = composition.parts.filter(p => p.board === board.id);
  check(parts.length > 0 && parts.length <= 32, "Expected 1–32 assigned components on " + board.id);
  const local = composition.nets.filter(n => n.board === board.id);
  const symbols = new Map<string,SymbolDefinition>(), footprints = new Map<string,Footprint>();
  const components = parts.map(p => {
    const d = lookup(project.circuits, p.circuit).data;
    const prefix = p.id.split(":")[0] + ":";
    const symbol = projected(prefix + p.symbol);
    symbols.set(symbol, { ...lookup(d.symbols, p.symbol), id: symbol });
    // Circuit v1 requires one declaration per library member.
    const fp = lookup(d.footprints, p.land);
    const shared = footprints.get(p.footprint);
    if (shared) check(shared.pads.join() === fp.pads.join(), "Conflicting land definitions");
    else footprints.set(p.footprint, { ...fp, id: projected(prefix + p.land) });
    return { id: projected(p.id), ref: p.ref, value: p.value, symbol, footprint: footprints.get(p.footprint)!.id };
  });
  const constraints: Circuit["constraints"][number][] = [];
  const labels = localLabels(local);
  const nets = local.map(n => {
    const id = projected(n.sources[0]!);
    const name = labels.get(n.id)!;
    const limits = n.sources.flatMap(source => {
      const [block, net] = source.split(":");
      const d = lookup(project.circuits, lookup(project.blocks, block!).circuit).data;
      return d.constraints.filter(c => c.net === net).map(c => ({ ...c, id: projected(block + ":" + c.id) }));
    }).sort(byId);
    if (limits.length) constraints.push({ id: limits[0]!.id, net: id, maxPins: Math.min(...limits.map(l => l.maxPins)) });
    const terminals = parts.flatMap(p => p.pins.filter(pin => pin.net === n.id)
      .map(pin => ({ component: projected(p.id), pin: pin.id.split(":").at(-1)! })));
    return { id, name, terminals };
  });
  const circuit: Circuit = { version: "1", project: board.id, symbols: [...symbols.values()],
    footprints: [...footprints.values()], components, nets, constraints };
  const reverse = new Map([...parts.map(p => [projected(p.id),p.id] as const),
    ...local.map(n => [projected(n.sources[0]!),n.id] as const)]);
  const data = fields(board.data, "version outline stackup placements segments vias");
  function resolve(key: unknown, sources: string[], path: string) {
    check(typeof key === "string", path + " — Expected source ID");
    const matches = sources.filter(s => key === s || s.endsWith(":" + key));
    const label = /^[a-z][a-z0-9-]{0,31}(:[a-z][a-z0-9-]{0,31})?$/.test(key) ? " " + key : "";
    check(matches.length === 1, path + (matches.length ? " — Ambiguous" : " — Unknown") + " layout ID" + label);
    return matches[0]!;
  }
  function route(value: unknown, keys: string, path: string) {
    const item = fields(value, keys, "", path);
    const source = resolve(item.net, local.flatMap(n => n.sources), path + ".net");
    return { ...item, net: projected(local.find(n => n.sources.includes(source))!.sources[0]!) };
  }
  // validate() in generateBoard checks all remaining fields, units and geometry.
  const layout = { ...data, placements: list(data.placements, 32, (v,i) => {
    const path = `$.placements[${i}]`;
    const item = fields(v, "component at clockwise", "", path);
    return { ...item, component: projected(resolve(item.component, parts.map(p => p.id), path + ".component")) };
  }), segments: list(data.segments, 1024, (v,i) => route(v, "id net layer start end width", `$.segments[${i}]`)),
    vias: list(data.vias, 1024, (v,i) => route(v, "id net at diameter drill", `$.vias[${i}]`)) } as unknown as Layout;
  return { circuit: encode(circuit), layout, reverse };
}
