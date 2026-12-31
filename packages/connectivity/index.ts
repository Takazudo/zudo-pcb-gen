import type { Board } from "../kicad/index.ts";
import type { SourceForm } from "../kicad/model.ts";
import { children } from "../kicad/sexpr.ts";
import type { Diagnostic, ObjectId } from "../contracts/index.ts";
import { spatialContact } from "./spatial.ts";
import { disk, enclosed, fill, rounded, trace, type Shape } from "./geometry.ts";

export type Copper = {
  id: string;
  source: ObjectId | null;
  kind: "pad" | "via" | "track" | "arc" | "pour";
  net: string;
  layers: string[];
  shape: Shape;
  bore?: Shape | undefined;
  length?: number;
  ref?: string;
  pin?: string;
  value?: string;
  terminal?: string;
};
type Contacts = Map<string, string[]>;

export type InspectionOptions = {
  signal?: AbortSignal;
  // Synchronous checkpoints. A caller can abort from this callback.
  onProgress?: (progress: { objects: number; comparisons: number; work: number; complete: boolean }) => void;
  /** Optional tighter bound for the whole inspection. */
  maxWork?: number;
};

function contacts(items: Copper[], compare: () => void, contact: ReturnType<typeof spatialContact>): Contacts {
  const links = new Map<string,string[]>(items.map(i=>[i.id,[]]));
  const ordered = [...items].sort((a,b)=>a.shape.left-b.shape.left);
  for (const [index,a] of ordered.entries()) {
    for (let j=index+1;j<ordered.length;j++) {
      const b = ordered[j]!;
      if (a.shape.right < b.shape.left) break;
      compare();
      if (!a.layers.some(l=>b.layers.includes(l)) ||
          a.shape.top>b.shape.bottom || b.shape.top>a.shape.bottom) continue;
      if (!contact(a,b)) continue;
      links.get(a.id)!.push(b.id);
      links.get(b.id)!.push(a.id);
    }
  }
  return links;
}

function netView(name: string, all: Copper[], links: Contacts, cuts: readonly string[]) {
  const removed = new Set(cuts);
  for (const id of removed) {
    if (!all.some(i=>i.id===id && ["via","arc","track"].includes(i.kind)))
      throw Error("Cut must target a track or via on this net");
  }
  const items = all.filter(i=>!removed.has(i.id));
  const byId = new Map(items.map(i=>[i.id,i]));
  const pads = items.filter(i=>i.kind==="pad");
  const terminals = new Map<string,Copper[]>();
  for (const pad of pads) {
    if (!pad.terminal) continue;
    const occurrences = terminals.get(pad.terminal) ?? [];
    occurrences.push(pad);
    terminals.set(pad.terminal,occurrences);
  }
  function walk(start: string, end?: string) {
    const parents = new Map<string,string | null>([[start,null]]);
    for (const id of parents.keys()) {
      if (id===end) break;
      for (const next of links.get(id)!)
        if (byId.has(next) && !parents.has(next)) parents.set(next,id);
    }
    return parents;
  }
  const visited = new Set<string>();
  const islands: Copper[][] = [];
  for (const item of items) {
    if (visited.has(item.id)) continue;
    const members = [...walk(item.id).keys()];
    islands.push(members.map(id=>byId.get(id)!));
    for (const id of members) visited.add(id);
  }
  const groups = islands.map(group=>group.filter(i=>i.kind==="pad")).filter(group=>group.length);
  function path(start: string,end: string) {
    if (!byId.has(start) || !byId.has(end)) return;
    const parents = walk(start,end);
    if (!parents.has(end)) return;
    const steps: Copper[] = [];
    for (let id: string | null=end; id!==null; id=parents.get(id)!) steps.push(byId.get(id)!);
    return { items: steps.reverse(), trackMm: steps.reduce((sum,i)=>sum+(i.length??0),0)/1e6 };
  }
  function simulate(ids: readonly string[]): NetView {
    return netView(name,all,links,ids);
  }
  return { name, items, pads, terminals, islands, groups, path, simulate };
}
export type NetView = ReturnType<typeof netView>;

export function inspectCopper(board: Board, diagnostics: readonly Diagnostic[] = [], source?: SourceForm,
                              options: InspectionOptions = {}) {
  const { signal, onProgress, maxWork = 50_000_000 } = options;
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(maxWork) || maxWork<1 || maxWork>50_000_000)
    throw RangeError("Invalid copper inspection work limit");
  // The normalized board does not carry chamfer or per-layer padstack fields.
  const padForms = new Map(source && source.root.tag==="kicad_pcb" ?
    children(source.root,"footprint").flatMap(fp=>children(fp,"pad").map(p=>[p.span[0],p] as const)) : []);
  const layers = board.stack.map(l=>l.name).filter(n=>n.endsWith(".Cu"));
  if (!layers.length || new Set(layers).size!==layers.length || layers.length>64)
    throw Error("Invalid copper stack");
  const warnings = new Set<string>();
  const limited = new Set<string>();
  const items: Copper[] = [];
  const ids = new Set<string>();
  let edges = 0, comparisons = 0, work = 0, next = 4096;
  function report(complete = false) {
    signal?.throwIfAborted();
    onProgress?.({ objects:items.length, comparisons, work, complete });
    signal?.throwIfAborted();
  }
  // Bound all nets together. No partial graph can escape an exhausted
  // budget, including a graph with apparent opens from unchecked contacts.
  function compare() {
    if (++comparisons>2_000_000)
      throw Error("Too many overlapping copper objects · inspection incomplete after 2000000 comparisons");
    if (comparisons%4096===0) report();
  }
  const contact = spatialContact(cost=>{
    if (work+cost>maxWork)
      throw Error("Copper intersections exceed inspection limits · inspection incomplete at work limit "+maxWork);
    work += cost;
    if (work>=next) {
      report();
      next = work+4096;
    }
  });
  const skipped = new Set(diagnostics.filter(d=>d.code==="kicad.pad").map(d=>d.origin?.span?.[0]));
  function omit(net: string, reason: string) {
    limited.add(net);
    warnings.add(reason);
  }
  const polygons = board.omittedPolygons;
  for (const name of polygons.nets) omit(name,"Assigned copper polygons omitted");
  if (polygons.unassignedCopper) warnings.add("Unassigned copper polygons omitted");
  function add(item: Omit<Copper,"id">) {
    if (!item.layers.length || item.layers.some(l=>!layers.includes(l)))
      throw Error("Unknown copper layer");
    edges += item.shape.edges.length;
    if (ids.size>=20_000 || edges>150_000) throw Error("Copper object or edge budget exceeded");
    const id = item.kind==="pour" || !item.source ? "local:"+items.length : item.source;
    if (ids.has(id)) throw Error("Duplicate copper identity");
    ids.add(id);
    items.push({ ...item,id });
    if (items.length%256===0) report();
  }
  function expand(names: string[]) {
    const outer = [layers[0]!,layers.at(-1)!];
    return names.includes("*.Cu") ? layers : names.includes("F&B.Cu") ? outer :
      names.filter(l=>l.endsWith(".Cu"));
  }
  for (const [index,fp] of board.footprints.entries()) {
    for (const pad of fp.pads) {
      const { net, shape, width, height, angle, centre, drill, pin } = pad;
      const copper = expand(pad.layers);
      if (pad.type==="np_thru_hole" || !copper.length) continue;
      const span = pad.origin.span;
      const raw = span && padForms.get(span[0]);
      const verified = raw && raw.span[1]===span[1] && source?.origin.hash===pad.origin.hash &&
        source.origin.source===pad.origin.source;
      if ((shape==="roundrect" && !verified) ||
          (verified && children(raw).some(c=>c.tag==="chamfer" || c.tag==="chamfer_ratio"))) {
        omit(net,"Unsupported or unverified pad corner omitted");
        continue;
      }
      if ((verified && children(raw,"padstack").length) || skipped.has(span?.[0]) ||
          !["circle","oval","rect","roundrect"].includes(shape) ||
          (shape==="circle" && width!==height) || !["smd","connect","thru_hole"].includes(pad.type)) {
        omit(net,"Unsupported pad geometry omitted");
        continue;
      }
      if ((pad.type==="thru_hole")!==!!drill || (!drill && copper.length!==1)) {
        omit(net,"Ambiguous pad plating or span omitted");
        continue;
      }
      const ratio = shape==="rect" ? 0 : shape==="roundrect" ? Number(pad.roundRectRatio) : 0.5;
      if (!(ratio>=0 && ratio<=0.5)) {
        omit(net,"Unknown corner radius omitted");
        continue;
      }
      const surface = rounded(centre,width,height,angle,Math.round(2*ratio*Math.min(width,height)),drill?.offset);
      const bore = drill ? rounded(centre,drill.width,drill.height,angle,Math.min(drill.width,drill.height)) : undefined;
      if (bore && !enclosed(surface,bore)) {
        omit(net,"Invalid annulus omitted");
        continue;
      }
      if (angle%90_000_000 || shape==="roundrect") warnings.add("Rotated or rounded geometry uses half-nm rounding");
      add({ source:pad.id, net, layers:copper, kind:"pad", pin, ref:fp.ref??"?", value:fp.value??"",
        terminal:pin ? JSON.stringify([fp.id??index,pin]) : "",
        shape:surface, bore });
    }
  }
  for (const t of board.traces) {
    if (t.mid) warnings.add("Arc contacts use chords with up to 1 µm sag");
    add({ source:t.id,net:t.net,kind:t.mid?"arc":"track",layers:[t.layer],...trace(t) });
  }
  for (const v of board.vias) {
    const a = layers.indexOf(v.layers[0]!), b = layers.indexOf(v.layers[1]!);
    if (v.layers.length!==2 || a<0 || b<0 || a===b || !v.drill || v.drill.offset ||
        v.drill.width!==v.drill.height || v.drill.width>=v.diameter) {
      omit(v.net,"Unknown via span or drill omitted");
      continue;
    }
    add({ source:v.id,net:v.net,kind:"via",layers:layers.slice(Math.min(a,b),Math.max(a,b)+1),
      shape:disk(v.centre,v.diameter),bore:disk(v.centre,v.drill.width) });
  }
  for (const zone of board.zones) {
    if (zone.keepout || !expand(zone.layers).length) continue;
    if (!zone.fills.length) omit(zone.net,"Unfilled zone omitted");
    for (const polygon of zone.fills) {
      if (!expand(zone.layers).includes(polygon.layer)) throw Error("Fill outside zone layers");
      warnings.add("Stored fills only · freshness unknown");
      add({ source:zone.id,net:zone.net,kind:"pour",layers:[polygon.layer],shape:fill(polygon.points) });
    }
  }
  const byName = new Map<string,Copper[]>();
  for (const item of items) {
    if (!item.net) continue;
    const group = byName.get(item.net) ?? [];
    group.push(item);
    byName.set(item.net,group);
  }
  for (const name of limited) if (name && !byName.has(name)) byName.set(name,[]);
  const nets = new Map<string,NetView>();
  report();
  for (const [name,group] of byName) nets.set(name,netView(name,group,contacts(group,compare,contact),[]));
  report(true);
  function search(query: string) {
    const term = query.trim().toLowerCase();
    return [...nets.values()].filter(n=>n.name.toLowerCase().includes(term) ||
      n.pads.some(p=>(p.ref+"."+p.pin+" "+p.value).toLowerCase().includes(term)));
  }
  return { items,layers,nets,search,warnings:[...warnings],limited,
    omittedCopper:polygons.unassignedCopper || polygons.nets.length>0 };
}
export type Inspection = ReturnType<typeof inspectCopper>;
