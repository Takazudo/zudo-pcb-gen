import { indexObjects, nm, objectId, type ObjectId, type Revision } from "../contracts/index.ts";
import { layout } from "../schematic-layout/index.ts";
import { compareLinks, worldPoint, type Assembly, type Link, type Port } from "./assembly.ts";
import { definitions, schematic } from "./identity.ts";
import { lookup } from "./check.ts";
import type { Net, Part } from "./compose.ts";
import { contacts, type BoardEntry, type Geometry } from "./physical.ts";
import type { Sheet } from "./read.ts";

export type Base = {
  revision: Revision; parts: Part[]; nets: Net[]; ports: Port[]; links: Link[];
  sheets: Sheet[]; inventory: BoardEntry[]; boards: Geometry[]; assembly: Assembly | null;
};

type Category = "freshness" | "correspondence" | "continuity" | "models" | "assembly" | "external" | "assignment";
type Finding = { category: Category; code: string; object: string; severity: "warning" | "info" | "error" };

export function derive(base: Base) {
  const { revision, parts, nets, ports, inventory, assembly } = base;
  const symbols = definitions(parts);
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
  for (const net of nets) add(net.id, "net", boardId(net.board));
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
  return { version: 1 as const, revision, parts: occurrences, symbols, signals, nets, sheets, inventory, boards, ports, links, assembly, objects, reverse, diagnostics };
}
export type ViewV1 = ReturnType<typeof derive>;

export function presentation(sheets: Sheet[], parts: Part[]) {
  const used = new Set(sheets.flatMap(s => s.parts));
  const rest = parts.map(p => p.id).filter(id => !used.has(id));
  if (!rest.length) return sheets;
  let i = 0;
  while (sheets.some(s => s.id === "auto" + i)) i++;
  return [...sheets, { id: "auto" + i, title: "Automatic", parts: rest }];
}
