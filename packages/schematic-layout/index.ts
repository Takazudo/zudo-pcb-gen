import { indexObjects, type ObjectId } from "../contracts/index.ts";
import type { CircuitSheet, Contact, Part, Signal } from "./source.ts";

export type { CircuitSheet, Contact, Part, Signal } from "./source.ts";

type Row = { pin: Contact; y: number };
type SymbolPlacement = { part: Part; rows: Row[]; top: number; height: number };
type Wire = { signal: Signal; taps: Row[]; x: number; from: number; to: number };

// Group indexed members, without inventing missing bits or collapsing any
// individual electrical nodes. A bracket is never a junction.
export function bundles<T extends Signal>(nets: readonly T[]) {
  const byName = new Map<string,T[]>();
  const result: { bus: string | null; members: T[] }[] = [];
  for (const net of nets) {
    const stem = /^(.+)\[\d+\]$/.exec(net.name)?.[1];
    if (!stem) { result.push({bus:null,members:[net]}); continue; }
    let members = byName.get(stem);
    if (!members) {
      members = [];
      byName.set(stem,members);
      result.push({ bus:stem,members });
    }
    members.push(net);
  }
  for (const bundle of result) {
    if (bundle.members.length < 2) bundle.bus = null;
    else bundle.members.sort((a,b) => Number(a.name.slice(a.name.lastIndexOf("[")+1,-1))
      - Number(b.name.slice(b.name.lastIndexOf("[")+1,-1)));
  }
  return result;
}

export function layout(sheet: CircuitSheet, only?: ObjectId) {
  const signals = indexObjects(sheet.nets);
  indexObjects(sheet.parts);
  indexObjects(sheet.parts.flatMap(p => p.pins));
  if (only && !signals.has(only)) throw Error("Unknown signal");
  const neighbors = new Map<ObjectId, Set<Part>>();
  for (const part of sheet.parts) {
    if (!part.pins.length) throw Error("Empty symbol");
    for (const pin of part.pins) {
      if (!signals.has(pin.net)) throw Error("Unknown signal");
      if (!neighbors.has(pin.net)) neighbors.set(pin.net,new Set());
      neighbors.get(pin.net)!.add(part);
    }
  }
  if (neighbors.size !== signals.size) throw Error("Empty net");

  // Breadth-first connected islands. Assign one horizontal channel per
  // terminal. Pins never share a y, including multiple taps on the same part.
  const pending = new Set(only ? neighbors.get(only) : sheet.parts);
  const placements: SymbolPlacement[] = [];
  const taps = new Map<ObjectId, Row[]>();
  let y = 14;
  while (pending.size) {
    const seed = pending.values().next().value!;
    const queue = new Set([seed]);
    for (const part of queue) {
      pending.delete(part);
      const top = y;
      const rows = part.pins.map(pin => {
        const row = { pin, y:y+26 };
        y += 38;
        if (!only || pin.net === only) {
          if (!taps.has(pin.net)) {
            taps.set(pin.net,[]);
            for (const peer of neighbors.get(pin.net)!) if (pending.has(peer)) queue.add(peer);
          }
          taps.get(pin.net)!.push(row);
        }
        return row;
      });
      y += 14;
      placements.push({part, rows, top, height:y-top});
      y += 12;
    }
    y += 16;
  }
  // Allocate adjacent, distinct columns to each bus. Reuse a column only
  // when the previous vertical span is strictly above the next one.
  const wires: Wire[] = [];
  const ends: number[] = [];
  const buses: { name:string; left:number; right:number; top:number }[] = [];
  const column = (i:number) => 368+24*i;
  for (const {bus,members} of bundles([...taps.keys()].map(id => signals.get(id)!))) {
    const spans = members.map(signal => {
      const rows = taps.get(signal.id)!;
      return { signal, taps:rows, from:rows[0]!.y, to:rows.at(-1)!.y };
    });
    const top = Math.min(...spans.map(s => s.from));
    let start = 0;
    while (spans.some((_,i) => (ends[start+i] ?? 0) >= top-20)) start++;
    spans.forEach((span,i) => {
      ends[start+i] = span.to;
      wires.push({...span, x:column(start+i)});
    });
    if (bus) buses.push({name:bus,left:column(start),right:column(start+spans.length-1),top:top-16});
  }
  return { width:column(ends.length), height:y, placements, wires, buses };
}

// Reflow the connected walk into bounded views. Never partition a conductor
// by display name. Page membership is presentation data keyed by signal ID.
// Large blocks can span pages; their contacts retain the original identifiers.
export function circuitPages(sheet:CircuitSheet, only?:ObjectId) {
  const ordered = layout(sheet,only).placements;
  const pages: CircuitSheet[] = [];
  let parts: Part[] = [];
  let used = 0;
  const finish = () => {
    if (!parts.length) return;
    const ids = new Set(parts.flatMap(p => p.pins.map(pin => pin.net)));
    pages.push({parts,nets:sheet.nets.filter(n => ids.has(n.id))});
    parts = [];
    used = 0;
  };
  for (const {part} of ordered) {
    for (let i=0; i<part.pins.length; i+=8) {
      const pins = part.pins.slice(i,i+8);
      if (only && !pins.some(pin => pin.net===only)) continue;
      if (used+pins.length>8) finish();
      parts.push({...part,pins});
      used += pins.length;
    }
  }
  finish();
  return pages;
}
