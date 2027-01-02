import { indexObjects, nm, objectId, type ObjectId, type Revision } from "../contracts/index.ts";
import { layout } from "../schematic-layout/index.ts";
import { compareLinks, worldPoint, type Assembly, type Link, type Port } from "./assembly.ts";
import { definitions, schematic } from "./identity.ts";
import { check, lookup, unique } from "./check.ts";
import type { Net, Part } from "./compose.ts";
import { contacts, type BoardEntry, type Geometry } from "./physical.ts";
import { notices as inspect, type Notices } from "./notices.ts";
import type { Sheet } from "./read.ts";

export type Base = {
  revision: Revision; parts: Part[]; nets: Net[]; ports: Port[]; links: Link[];
  sheets: Sheet[]; inventory: BoardEntry[]; boards: Geometry[]; assembly: Assembly | null;
  notices?: Notices | undefined;
};

type Category = "intent" | "freshness" | "correspondence" | "continuity" | "models" | "assembly" | "external" | "assignment" | "copper";
type Finding = { category: Category; code: string; object: string; severity: "warning" | "info" | "error"; peer?: ObjectId };

export type CircuitIntent = { id: string; version: "1" | "2"; unresolved: string[] };

// Count real terminals across the whole source, never a board projection,
// sheet or linked signal. The declaration alone decides which nets are open.
function sourceIntent(parts: Part[], circuits?: CircuitIntent[]) {
  const used = new Set(parts.map(p => p.circuit));
  // View 1 has no intent table. Every source must still be complete.
  circuits ??= [...used].map(id => ({ id, version: "1", unresolved: [] }));
  unique(circuits.map(c => c.id), "circuit");
  for (const c of circuits) {
    check(used.has(c.id) && (c.version === "2" || !c.unresolved.length), "Invalid circuit intent");
    unique(c.unresolved, "unresolved net");
  }
  const blocks = new Map<string, { circuit: CircuitIntent; counts: Map<string, number> }>();
  for (const p of parts) {
    const block = p.id.split(":")[0]!;
    const entry = blocks.get(block) ?? { circuit: lookup(circuits, p.circuit), counts: new Map<string, number>() };
    check(entry.circuit.version === "1" || !p.board, "Logical circuit has a board assignment");
    for (const pin of p.pins) entry.counts.set(pin.source, (entry.counts.get(pin.source) ?? 0) + 1);
    blocks.set(block, entry);
  }
  const unresolved = new Set<string>();
  for (const [block, { circuit, counts }] of blocks) {
    check(counts.size <= 32, "Too many source nets");
    for (const id of circuit.unresolved) {
      const source = block + ":" + id;
      check(counts.has(source), "Unknown unresolved net");
      unresolved.add(source);
    }
    for (const [source, count] of counts)
      check(unresolved.has(source) ? count === 1 : count >= 2 && count <= 64, "Invalid source terminal count");
  }
  return unresolved;
}

export function derive(base: Base, circuits?: CircuitIntent[]) {
  const { revision, parts, ports, inventory, assembly, notices } = base;
  const symbols = definitions(parts, base.nets);
  const unresolved = sourceIntent(parts, circuits);
  const nets: (Net & { status?: "unresolved" })[] = base.nets.map(n => {
    if (!n.sources.some(s => unresolved.has(s))) return n;
    check(n.board === null && n.sources.length === 1, "Invalid unresolved net scope");
    return { ...n, status: "unresolved" };
  });
  const { signals, occurrences } = schematic(parts,nets,ports,base.links);
  const diagnostics: Finding[] = [];
  const report = (category: Category, state: string, object: string, severity: Finding["severity"] = "warning") =>
    diagnostics.push({ category, code: "project." + category + "." + state, object, severity });
  report("freshness", "snapshot", revision.project, "info");
  report("external", "not-run", revision.project);
  const links = compareLinks(ports, base.links, assembly);
  for (const link of links) if (!["paired","local"].includes(link.state))
    report("assembly", link.state, "link:" + link.id, "error");

  const objects: { id: ObjectId; kind: string; owner: string | null }[] = [];
  const add = (id: string, kind: string, owner: string | null = null) =>
    objects.push({ id: objectId(id), kind, owner });
  const boardId = (id: string | null) => id && "board:" + id;
  for (const signal of signals) add(signal.id, "signal");
  for (const net of nets) {
    add(net.id, "net", boardId(net.board));
    if (net.status) report("intent", "unresolved", net.id);
  }
  for (const part of parts) {
    add(part.id, "part", boardId(part.board));
    if (!part.board) report("assignment", "no-board", part.id);
    for (const pin of part.pins) add(pin.id, "pin", part.id);
  }
  for (const port of ports) add("port:" + port.id, "port", port.pin);
  for (const link of links) add("link:" + link.id, "link");
  const sheets = base.sheets.map(s => {
    add("sheet:" + s.id, "sheet");
    const selected = s.parts.map(key => {
      const p = lookup(occurrences,key);
      return { ...p, pins: p.pins.map(pin => ({ ...pin, net: pin.signal })) };
    });
    const used = new Set(selected.flatMap(p => p.pins.map(pin => pin.net)));
    const drawing = layout({ parts: selected, nets: signals.filter(n => used.has(n.id)) });
    return { ...s, width: drawing.width, height: drawing.height,
      placements: drawing.placements.map(p => ({ part: p.part.id, top: p.top, height: p.height,
        rows: p.rows.map(r => ({ pin: r.pin.id, y: r.y })) })),
      wires: drawing.wires.map(w => ({ net: w.signal.id, x: w.x, from: w.from, to: w.to,
        taps: w.taps.map(t => t.pin.id) })) };
  });
  const pads = new Map<ObjectId,ObjectId[]>();
  const boards = base.boards.map(b => {
    const key = boardId(b.id)!;
    add(key, "board");
    report("correspondence", "matched", key, "info");
    const connected = contacts(b);
    for (const net of connected.nets) if (net.groups.length !== 1) report("continuity", "disconnected", net.id, "error");
    // Peers name the second object. Board status never depends on a notice.
    if (notices) for (const { state, object, peer } of inspect(b, connected.graph, notices))
      diagnostics.push({ category: "copper", code: "project.copper." + state, object, severity: "warning", ...(peer && { peer }) });
    const available = b.models.filter(m => m.state === "envelope").length;
    const models = !available ? "missing" : available === b.models.length ? "envelopes" : "partial";
    report("models", models, key, models === "envelopes" ? "info" : "warning");
    for (const m of b.models) if (m.state === "mismatch") report("models", "mismatch", m.part);
    for (const c of b.copper) {
      add(c.id, c.kind, c.net);
      if (c.kind === "pad") {
        const lands = pads.get(c.pin) ?? [];
        lands.push(c.id);
        pads.set(c.pin, lands);
      }
    }
    return { ...b, ...connected, modelStatus: models };
  });

  for (const instance of assembly?.instances ?? []) {
    const key = "instance:" + instance.id;
    const board = lookup(boards, instance.design);
    add(key, "instance", boardId(board.id));
    const t = instance.transform;
    if (!t) { report("assembly", "unplaced", key); continue; }
    // Check all extrema, including the illustrative body bounds. A signed
    // permutation maps each coordinate independently.
    for (const x of [board.start[0],board.end[0]]) for (const y of [board.start[1],board.end[1]])
      for (const z of [nm(0),board.thickness]) worldPoint(t, [x,y,z]);
    for (const m of board.models) {
      const [w,h,d] = m.size;
      const swapped = m.angle % 180000000;
      for (const sign of [-1,1]) worldPoint(t, [nm(m.at[0]+sign*Math.ceil((swapped?h:w)/2)),
        nm(m.at[1]+sign*Math.ceil((swapped?w:h)/2)),nm(board.thickness+d)]);
    }
  }
  indexObjects(objects);
  const reverse = parts.map(part => ({ part: part.id, sheets: sheets.filter(s => s.parts.includes(part.id)).map(s => s.id),
    pins: part.pins.map(p => ({ pin: p.id, pads: pads.get(p.id) ?? [] })) }));
  const data = { revision, parts: occurrences, symbols, signals, nets, sheets, inventory, boards, ports, links, assembly, objects, reverse, diagnostics,
    ...(notices && { notices }) };
  return circuits ? { version: 2 as const, circuits, ...data } : { version: 1 as const, ...data };
}
export type View = ReturnType<typeof derive>;
export type ViewV1 = Extract<View, { version: 1 }>;
export type ViewV2 = Extract<View, { version: 2 }>;

export function presentation(sheets: Sheet[], parts: Part[]) {
  const used = new Set(sheets.flatMap(s => s.parts));
  const rest = parts.map(p => p.id).filter(id => !used.has(id));
  if (!rest.length) return sheets;
  let i = 0;
  while (sheets.some(s => s.id === "auto" + i)) i++;
  return [...sheets, { id: "auto" + i, title: "Automatic", parts: rest }];
}
