import type { View as ProjectView } from "../project/view.ts";

export type Board = ProjectView["boards"][number];
export type Item = Board["copper"][number];

export function scopes(data: ProjectView) {
  return [
    ...(data.assembly?.instances ?? []).map(i => ({
      key: "instance:" + i.id, label: i.id + " · " + i.design, design: i.design,
    })),
    ...data.boards.map(b => ({ key: "board:" + b.id, label: b.id + " · design", design: b.id })),
  ];
}

// Keep a sheet that already shows the board. Otherwise take the first one in
// sheet order, which can be shared. The reader puts every part on a sheet, so
// the fallback only covers a scope without a design.
export function sheetFor(data: ProjectView, design: string | undefined, current: string) {
  const local = new Set<string>(data.parts.filter(p => p.board === design).map(p => p.id));
  const showing = data.sheets.filter(s => s.parts.some(id => local.has(id)));
  return (showing.find(s => s.id === current) ?? showing[0])?.id ?? current;
}

// The chosen board comes first, then the others as in the board list, then
// unassigned parts. References count naturally, so R2 precedes R10.
export function partOrder(data: ProjectView, design: string | undefined) {
  const boards = [design, ...data.boards.map(b => b.id).filter(id => id !== design), null];
  return data.parts.toSorted((a, b) => boards.indexOf(a.board) - boards.indexOf(b.board) ||
    a.ref.localeCompare(b.ref, "en", { numeric: true }) || (a.id < b.id ? -1 : 1));
}

// A design-local ID only has physical meaning together with the chosen scope.
// Never look up a pin, a net or an assembly occurrence by its visible label.
export function probe(data: ProjectView, id: string) {
  const item = data.boards.flatMap(b => b.copper).find(c => c.id === id);
  const terminal = item?.kind === "pad" ? item.pin : id;
  const owner = data.reverse.find(p => p.part === id || p.pins.some(pin => pin.pin === terminal));
  const part = data.parts.find(p => p.id === owner?.part);
  const pin = part?.pins.find(p => p.id === terminal);
  const net = data.nets.find(n => n.id === (item?.net ?? pin?.net ?? id));
  const pins = owner?.pins.filter(p => !pin || p.pin === pin.id) ?? [];
  const sheets = owner?.sheets ?? data.sheets.filter(s => data.parts.some(p =>
    s.parts.includes(p.id) && p.pins.some(t => t.net === net?.id))).map(s => s.id);
  return { item, part, pin, net, sheets, pads: pins.flatMap(p => p.pads),
    // A logical part's null board is its scope, even when no pin or net is selected.
    design: part ? part.board : net?.board, valid: !!(part || net) };
}
export type Probe = ReturnType<typeof probe>;

// IDs can be reused by a new snapshot. Follow geometry and value edits only
// while the object's owning part, terminal and electrical assignment agree.
export function sameAssignment(before: ProjectView, after: ProjectView, id: string) {
  const a=probe(before,id), b=probe(after,id);
  return a.valid && b.valid && a.design===b.design && a.item?.kind===b.item?.kind &&
    a.part?.id===b.part?.id && a.pin?.id===b.pin?.id && a.net?.id===b.net?.id;
}

// Only validated same-board contact edges. Connector navigation is independent.
export function path(board: Board, start: string, end: string) {
  const edges = new Map<string, readonly string[]>(board.graph.map(g => [g.id,g.neighbors]));
  const parent = new Map<string,string>([[start,""]]);
  if (edges.has(start)) for (const id of parent.keys()) {
    if (id === end) {
      const result = [];
      for (let at = id; at; at = parent.get(at)!) result.push(at);
      return result.reverse();
    }
    for (const next of edges.get(id)!) if (!parent.has(next)) parent.set(next,id);
  }
  return [];
}

export function connectors(data: ProjectView, scope: string, net: string) {
  const local = data.parts.flatMap(p => p.pins).filter(pin => pin.net === net);
  return data.ports.filter(port => local.some(pin => pin.id === port.pin)).flatMap(port =>
    data.links.filter(l => l.from === port.id || l.to === port.id).map(link => {
      const other = link.from === port.id ? link.to : link.from;
      const target = data.ports.find(p => p.id === other)!;
      const here = scope.slice("instance:".length) + ":" + port.id;
      const peers = data.assembly?.pairs.flatMap(p =>
        p.from === here ? [p.to] : p.to === here ? [p.from] : []) ?? [];
      const instance = scope.startsWith("instance:") && peers.length === 1 && peers[0]!.endsWith(":" + other)
        ? peers[0]!.split(":")[0] : undefined;
      return { link, target, scope: link.state === "local" ? scope :
        instance ? "instance:" + instance : "board:" + target.board };
    }));
}
