import { prefix } from "../circuit/index.ts";
import { objectId, type ObjectId } from "../contracts/index.ts";
import { byId, check, lookup, unique } from "./check.ts";
import type { Link, Port } from "./assembly.ts";
import type { Net, Part } from "./compose.ts";

// Display refs and board assignments are per occurrence. All other
// definition facts have to agree everywhere a block is instantiated.
export function definitions(parts: Part[], nets: Net[]) {
  const symbols = new Map<string, { id: ObjectId; kind: Part["kind"]; pins: { id: string; number: string }[] }>();
  const blocks = new Map<string, Part[]>();
  const data = new Map<string,string>();
  function agree(key: string, value: unknown) {
    const signature = JSON.stringify(value);
    check(!data.has(key) || data.get(key) === signature, "Inconsistent definition " + key);
    data.set(key,signature);
  }
  for (const p of parts) {
    const [block,component] = p.id.split(":") as [string,string];
    const group = blocks.get(block) ?? [];
    group.push(p);
    blocks.set(block,group);
    check(p.ref.startsWith(prefix[p.kind]), "Incorrect reference prefix");
    agree("block:" + block, p.circuit);
    const key = objectId("symbol:" + p.circuit + ":" + p.symbol);
    const pins = p.pins.map(pin => ({ id: pin.id.split(":").at(-1)!, number: pin.number })).sort(byId);
    const symbol = { id: key, kind: p.kind, pins };
    agree(key, symbol);
    symbols.set(key,symbol);
    agree("land:" + p.circuit + ":" + p.land, p.footprint);
    agree("component:" + p.circuit + ":" + component, [p.value,p.symbol,p.land,
      p.pins.map(pin => [pin.number,pin.source.split(":")[1]]).sort()]);
  }
  for (const group of blocks.values()) {
    const unassigned = group.filter(p => !p.board);
    unique(unassigned.map(p => p.ref), "unassigned reference in block");
    check(group.length <= 32, "Oversized block");
    agree("members:" + group[0]!.circuit, group.map(p => p.id.split(":")[1]).sort());
  }
  check(blocks.size <= 32, "Too many blocks");
  // A joined net displays only its first source's authored name. Other
  // aliases keep their own identities and board-local labels are separate.
  for (const net of nets) {
    const [block, local] = net.sources[0]!.split(":") as [string, string];
    const circuit = blocks.get(block)![0]!.circuit;
    agree("net:" + circuit + ":" + local, net.name);
    agree("net-name:" + circuit + ":" + net.name, local);
  }
  return [...symbols.values()].sort(byId);
}

// Source nets exist before any assignment. Only intended bindings join
// sources. Physical pairs, placement and the copper graph play no role.
export function schematic(parts: Part[], nets: Net[], ports: Port[], links: Link[]) {
  const groups = new Map<string,Set<string>>();
  const pins = parts.flatMap(p => p.pins);
  for (const pin of pins) groups.set(pin.source,new Set([pin.source]));
  for (const link of links) {
    const group = (port: string) => groups.get(lookup(pins,lookup(ports,port).pin).source)!;
    const merged = new Set([...group(link.from),...group(link.to)]);
    for (const source of merged) groups.set(source,merged);
  }
  const signal = new Map<string,ObjectId>();
  const signals = [...new Set(groups.values())].map(group => {
    const sources = [...group].sort();
    const id = objectId("signal:" + sources[0]!);
    for (const source of sources) signal.set(source,id);
    const local = nets.filter(n => group.has(n.sources[0]!));
    const names = local.filter(n => n.sources[0] === sources[0]).map(n => n.name);
    check(new Set(names).size === 1, "Inconsistent source labels");
    return { id, name: names[0]!, sources, nets: local.map(n => n.id).sort() };
  }).sort(byId);
  const occurrences = parts.map(p => ({ ...p, pins: p.pins.map(pin => ({
    ...pin, signal: signal.get(pin.source)!,
  })) }));
  return { signals, occurrences };
}
