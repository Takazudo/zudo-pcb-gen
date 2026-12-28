import { indexObjects, objectId, sameRevision, type ObjectId, type Revision } from "../contracts/index.ts";
import type { LogicalDesign, SymbolDefinition } from "../circuit/index.ts";
import { compareTerminals, netlist, type Board, type Project } from "../kicad/index.ts";
import { children, field, need, parse } from "../kicad/sexpr.ts";

export type Contact = Readonly<{ id: ObjectId; number: string; net: ObjectId }>;
export type Part = Readonly<{
  id: ObjectId; ref: string; value: string; footprint?: string | undefined;
  kind: SymbolDefinition["kind"] | "block";
  pins: readonly Contact[];
}>;
export type Signal = Readonly<{ id: ObjectId; name: string }>;
export type CircuitSheet = Readonly<{ parts: readonly Part[]; nets: readonly Signal[] }>;
type Pad = Board["footprints"][number]["pads"][number];

export function generated(design: LogicalDesign): CircuitSheet {
  return {
    nets: design.nets.map(n => ({ id: objectId(n.id), name: n.name })),
    parts: design.components.map(part => ({
      id: objectId(part.id), ref: part.ref, value: part.value,
      footprint: design.footprints.find(f => f.id === part.footprint)?.libraryId,
      kind: design.symbols.find(s => s.id === part.symbol)!.kind,
      pins: design.connections.filter(t => t.component === part.id)
        .map(t => ({ id: t.id, number: t.number, net: objectId(t.net) })),
    })),
  };
}

// Use KiCad's resolved S-expression export for electrical meaning. A sheet's
// drawn wires, reference text or similarly named board nets are insufficient.
// Accept only a single verified sheet with an exact pin and value inventory.
export function imported(project: Project, bytes: Uint8Array): CircuitSheet {
  const [sheet] = project.sheets;
  if (!sheet || project.sheets.length !== 1) throw Error("Expected one schematic sheet");
  if (sheet.symbols.length>256 || sheet.symbols.reduce((count,s) => count+s.pins.length,0)>2048)
    throw Error("Schematic exceeds inspection limits");
  const logical = netlist(bytes);
  const groups = children(need(parse(bytes), "nets"), "net");
  const ids = new Map<string, ObjectId>();
  for (const group of groups) {
    const name = field(group, "name");
    if (!name.trim() || ids.has(name) || !children(group, "node").length)
      throw Error("Empty or ambiguous net");
    // Snapshot-local only. The host must invalidate these on every import.
    ids.set(name, objectId("import:" + ids.size));
  }
  const remaining = new Map(logical.parts.map(p => [p.ref,p]));
  const assignments = new Map(logical.terminals.map(t => [JSON.stringify([t.ref,t.pin]), t.net]));
  const parts = sheet.symbols.map((symbol): Part => {
    const ref = symbol.reference;
    const part = ref && remaining.get(ref);
    if (!symbol.verifiedInstance || !symbol.id || !ref || !part || part.path !== "/" ||
        !symbol.pins.length) throw Error("Unverified symbol");
    if (part.value !== symbol.value)
      throw Error(ref+" value differs · schematic "+(symbol.value??"unknown")+" · export "+part.value);
    if (part.footprint && symbol.footprint && part.footprint !== symbol.footprint)
      throw Error(ref+" footprint differs · schematic "+symbol.footprint+" · export "+part.footprint);
    remaining.delete(ref);
    const pins = symbol.pins.map(pin => {
      const key = JSON.stringify([ref,pin.number]);
      const name = assignments.get(key);
      if (!pin.id || !name) throw Error("Unresolved terminal");
      assignments.delete(key);
      return { id: pin.id, number: pin.number, net: ids.get(name)! };
    });
    return { id: symbol.id, ref, value: part.value, footprint: symbol.footprint || part.footprint, kind: "block", pins };
  });
  if (remaining.size || assignments.size) throw Error("Extra netlist entries");
  return { parts, nets: Array.from(ids, ([name,id]) => ({ id,name })) };
}

// Both directions use object identity inside one accepted snapshot. Deliberately
// return all physical pads of a logical pin. Never reuse this after a refresh.
export function pairBoard(sheet: CircuitSheet, board: Board, names: "local" | "exact") {
  const nets = indexObjects(sheet.nets);
  if (new Set(sheet.nets.map(n => n.name)).size !== sheet.nets.length)
    throw Error("Ambiguous board signals");
  const pins = new Map<string, Contact>();
  const terminals = sheet.parts.flatMap(part => part.pins.map(pin => {
    const key = JSON.stringify([part.ref,pin.number]);
    if (pins.has(key)) throw Error("Duplicate logical contact");
    pins.set(key,pin);
    const signal = nets.get(pin.net);
    if (!signal) throw Error("Unknown signal");
    return { ref:part.ref, pin:pin.number, net:(names === "local" ? "/" : "") + signal.name };
  }));
  const delta = compareTerminals(board, { parts:[], terminals });
  if (delta.extra.length || delta.missing.length) throw Error("Board terminal mismatch");
  const contacts = new Map<Pad, Contact>();
  const pads = new Map<Contact, Pad[]>();
  const refs = new Set<string>();
  for (const fp of board.footprints) {
    if (!fp.ref || refs.has(fp.ref)) throw Error("Ambiguous footprint");
    refs.add(fp.ref);
    for (const pad of fp.pads) {
      if (pad.type === "np_thru_hole" || !pad.layers.some(layer => layer.endsWith(".Cu"))) continue;
      const pin = pins.get(JSON.stringify([fp.ref,pad.pin]));
      if (!pin) {
        if (pad.pin) throw Error("Extra board terminal");
        continue;
      }
      contacts.set(pad,pin);
      const matches = pads.get(pin) ?? [];
      matches.push(pad);
      pads.set(pin,matches);
    }
  }
  return {
    onBoard: (pin: Contact): readonly Pad[] => [...(pads.get(pin) ?? [])],
    onSheet: (pad: Pad) => contacts.get(pad),
  };
}

// Compare evidence from the complete file group, never two individually
// hashed source files. Equal properties cannot date an export or certify it.
export function compareParts(logical:{sheet:CircuitSheet; revision:Revision},
                             physical:{board:Board; revision:Revision}) {
  if (!sameRevision(logical.revision,physical.revision)) throw Error("Different project revisions");
  const remaining = new Map<string,Board["footprints"][number]>();
  for (const fp of physical.board.footprints) {
    if (!fp.ref?.trim() || remaining.has(fp.ref)) throw Error("Ambiguous footprint reference");
    remaining.set(fp.ref,fp);
  }
  const conflicts:string[] = [], unknown:string[] = [];
  const seen = new Set<string>();
  for (const {ref,value,footprint} of logical.sheet.parts) {
    if (!ref.trim() || seen.has(ref)) throw Error("Ambiguous schematic reference");
    seen.add(ref);
    const fp = remaining.get(ref);
    remaining.delete(ref);
    for (const [field,a,b] of [["value",value,fp?.value],["footprint",footprint,fp?.library]] as const) {
      if (!a?.trim() || !b?.trim()) unknown.push(ref+" "+field+" unknown");
      else if (a!==b) conflicts.push(ref+" "+field+" · schematic "+a+" · PCB "+b);
    }
  }
  for (const ref of remaining.keys()) unknown.push(ref+" missing from schematic");
  if (!seen.size) unknown.push("No component evidence");
  return {conflicts,unknown,state:conflicts.length?"Mismatch":unknown.length?"Unknown":"Matched"} as const;
}
