import { indexObjects, objectId, sameRevision, type ObjectId, type Revision } from "../contracts/index.ts";
import type { LogicalDesign, SymbolDefinition } from "../circuit/index.ts";
import { compareTerminals, netlist, type Board, type Project } from "../kicad/index.ts";
import { children, field, need, one, optional, parse, value } from "../kicad/sexpr.ts";

export type Contact = Readonly<{
  id: ObjectId; number: string; net: ObjectId;
  // Imported pin instances in source order, including the representative id.
  occurrences?: readonly ObjectId[];
}>;
export type Part = Readonly<{
  id: ObjectId; ref: string; value: string; footprint?: string | undefined;
  kind: SymbolDefinition["kind"] | "block";
  pins: readonly Contact[];
}>;
export type Signal = Readonly<{ id: ObjectId; name: string }>;
type PowerFlag = Readonly<{ id: ObjectId; ref: string; pin: ObjectId }>;
export type CircuitSheet = Readonly<{
  parts: readonly Part[]; nets: readonly Signal[]; powerFlags?: readonly PowerFlag[];
}>;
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
  return readAssignments(project, bytes, 256);
}

// Evidence for preconversion only. No schematic layout, paging or rendering.
export function importedForInspection(project: Project, bytes: Uint8Array): CircuitSheet {
  return readAssignments(project, bytes, 512);
}

function readAssignments(project: Project, bytes: Uint8Array, maxSymbols: 256 | 512): CircuitSheet {
  const [sheet] = project.sheets;
  if (!sheet || project.sheets.length !== 1) throw Error("Expected one schematic sheet");
  if (sheet.symbols.length>maxSymbols || sheet.symbols.reduce((count,s) => count+s.pins.length,0)>2048)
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
  const powerFlags: PowerFlag[] = [];
  const parts: Part[] = [];
  const seen = new Set<string>();
  for (const symbol of sheet.symbols) {
    const ref = symbol.reference;
    if (!symbol.verifiedInstance || !symbol.id || !ref || seen.has(ref) ||
        !symbol.pins.length) throw Error("Unverified symbol");
    seen.add(ref);
    const part = remaining.get(ref);
    if (!part && /^#FLG[0-9]+$/.test(ref) && symbol.value === "PWR_FLAG" &&
        symbol.lib.endsWith(":PWR_FLAG") &&
        symbol.inBom === "no" && symbol.onBoard === "no" && !symbol.footprint &&
        symbol.definition && one(symbol.definition, "power") && symbol.pins.length === 1) {
      const pin = symbol.pins[0]!;
      const pins = [symbol.definition, ...children(symbol.definition, "symbol")]
        .flatMap(unit => children(unit, "pin"));
      if (pin.id && pin.number === "1" && pins.length === 1 && value(pins[0]!) === "power_out" &&
          optional(pins[0]!, "number") === pin.number) {
        powerFlags.push({id:symbol.id, ref, pin:pin.id});
        continue;
      }
    }
    if (!part || part.path !== "/") throw Error("Unverified symbol");
    if (part.value !== symbol.value)
      throw Error(ref+" value differs · schematic "+(symbol.value??"unknown")+" · export "+part.value);
    if (part.footprint && symbol.footprint && part.footprint !== symbol.footprint)
      throw Error(ref+" footprint differs · schematic "+symbol.footprint+" · export "+part.footprint);
    remaining.delete(ref);
    // The vE export has one assignment per (reference, number). Group only
    // within this verified instance, never across symbols sharing a reference.
    const instances = new Map<string, ObjectId[]>();
    for (const pin of symbol.pins) {
      if (!pin.id) throw Error("Unresolved terminal");
      const group = instances.get(pin.number) ?? [];
      group.push(pin.id);
      instances.set(pin.number, group);
    }
    const pins = Array.from(instances, ([number, occurrences]) => {
      const key = JSON.stringify([ref,number]);
      const name = assignments.get(key);
      if (!name) throw Error("Unresolved terminal");
      assignments.delete(key);
      return { id: occurrences[0]!, number, net: ids.get(name)!, occurrences };
    });
    parts.push({ id: symbol.id, ref, value: part.value, footprint: symbol.footprint || part.footprint, kind: "block", pins });
  }
  if (remaining.size || assignments.size) throw Error("Extra netlist entries");
  return { parts, nets: Array.from(ids, ([name,id]) => ({ id,name })), powerFlags };
}

// Only explicit board-only, unconnected holes may share a placeholder.
// They remain on the native board, outside the electrical reference index.
export function isMountingPlaceholder(fp: Board["footprints"][number]) {
  return !!(fp.ref === "REF**" && !fp.path && fp.uuid && fp.id && fp.pads.length &&
        ["board_only","exclude_from_pos_files","exclude_from_bom"].every(a => fp.attributes.includes(a)) &&
        fp.pads.every(p => p.type === "np_thru_hole" && p.drill && !p.pin && !p.net));
}

function inventory(board: Board) {
  const components = new Map<string,Board["footprints"][number]>();
  const mechanical = new Set<ObjectId>();
  for (const fp of board.footprints) {
    if (isMountingPlaceholder(fp) && fp.id && fp.ref) {
      if (mechanical.has(fp.id) || components.has(fp.ref)) throw Error("Ambiguous footprint identity");
      mechanical.add(fp.id);
      continue;
    }
    if (!fp.ref?.trim() || components.has(fp.ref) || (fp.ref === "REF**" && mechanical.size))
      throw Error("Ambiguous footprint reference");
    components.set(fp.ref,fp);
  }
  return {components, mechanical:[...mechanical]};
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
  for (const fp of inventory(board).components.values()) {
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
  const {components:remaining, mechanical} = inventory(physical.board);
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
  return {conflicts,unknown,mechanical,state:conflicts.length?"Mismatch":unknown.length?"Unknown":"Matched"} as const;
}
