import { silkMarks } from "../scene/silk.ts";
import { digest, projectId, request, revision, sourceId, type Origin, type Request } from "../contracts/index.ts";
import { importProject, type Board, type Files } from "../kicad/index.ts";
import type { Identity } from "../kicad/model.ts";
import { compareParts, importedForInspection, isMountingPlaceholder, pairBoard } from "../schematic-layout/source.ts";
import { readAssembly } from "./assembly.ts";
import { check, encode, fields, id, list, match, parse, ProjectError, scope, unique } from "./check.ts";
import { checkAssembly, checksum, inspectionBoard, readPortable } from "./portable.ts";
import type { Drill, InspectionBoard, XY } from "./inspection-types.ts";

export const resourceLimit = 8 * 1024 * 1024;
export const totalLimit = 24 * 1024 * 1024;
export function inspectionManifest(input: unknown) {
  const m = fields(input, "version product boards", "assembly");
  check(m.version === 3, "Expected inspection manifest");
  const product = projectId(id(m.product));
  const boards = list(m.boards, 6, row => {
    const b = fields(row, "id stem", "pcb schematic netlist prepared silk");
    const design = scope(b.id);
    check(b.silk === undefined || b.silk === true, "Expected explicit silk opt-in");
    const stem = match(b.stem, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
    const base = "boards/" + design + "/" + stem;
    const file = (role: string, suffix: string, hash: unknown) => ({
      source: sourceId(role + ":" + design), path: base + suffix, hash: digest(hash as string),
    });
    check((b.schematic === undefined) === (b.netlist === undefined), "Supply a schematic and matching export together");
    if (b.prepared !== undefined) {
      check(b.pcb === undefined && b.schematic === undefined, "Ambiguous inspection input");
      return { design, stem, prepared: true, silk:!!b.silk, files: [file("prepared", ".json", b.prepared)] };
    }
    const files = [file("board", ".kicad_pcb", b.pcb)];
    if (b.schematic !== undefined)
      files.push(file("sheet", ".kicad_sch", b.schematic), file("export", ".net", b.netlist));
    return { design, stem, prepared: false, silk:!!b.silk, files };
  }, 1);
  unique(boards.map(b => b.design), "board");
  const assembly = m.assembly === undefined ? null : readAssembly(m.assembly, true);
  return { product, boards, assembly };
}

const xy = (p: {x:number; y:number}): XY => [p.x,p.y];
function drill(d: Board["vias"][number]["drill"]): Drill {
  return d && { width: d.width, height: d.height, offset: d.offset && xy(d.offset) };
}

async function convert(ticket: Request, row: ReturnType<typeof inspectionManifest>["boards"][number],
  resources: Files, origins: Origin[]) {
  const { design, stem, files } = row;
  const read = (i: number) => resources.get(files[i]!.path)!;
  const origin = (index: number, format: string, formatVersion: string) => {
    const {source,hash} = files[index]!;
    origins.push({ source, hash, format, formatVersion });
  };
  if (row.prepared) {
    const data = fields(parse(read(0)), "version board");
    const b = inspectionBoard(data.board);
    check(data.version === 1 && b.id === design && b.correspondence === "board-only", "Wrong prepared board");
    check(row.silk || !b.silk.length, "Silk requires explicit approval");
    origin(0, "prepared", "1");
    return b;
  }
  const group = new Map([[stem + ".kicad_pcb", read(0)]]);
  if (files.length === 3) group.set(stem + ".kicad_sch", read(1));
  const result = await importProject(ticket, stem, group);
  check(result.ok && result.snapshot.data.board, "Invalid KiCad input");
  const project = result.snapshot.data, board = project.board!;
  origin(0, "pcb", project.documents.get(stem + ".kicad_pcb")!.origin.formatVersion);
  const warnings = new Set(result.diagnostics.map(d => d.code));
  warnings.add("graphics-omitted");
  warnings.add("models-unavailable");
  warnings.add("continuity-not-run");
  if (board.zones.length) warnings.add("stored-fill-freshness-unknown");
  const silk = row.silk ? silkMarks(project.documents.get(stem + ".kicad_pcb")!.root) : null;
  for (const layer of silk?.omittedLines ?? []) warnings.add("omitted." + layer);
  for (const layer of board.omittedPolygons.layers)
    if (!silk || !layer.endsWith(".SilkS") || silk.omitted.has(layer)) warnings.add("omitted." + layer);
  const key = (item: Identity) => {
    check(item.id || item.origin.span, "Missing object identity");
    return design + ":" + (item.id ?? "span:" + item.origin.span![0]);
  };
  const nets = board.nets.map((name,i) => ({ id: design + ":net:" + i, name }));
  const names = new Map(nets.map(n => [n.name,n.id]));
  const net = (name: string) => name ? names.get(name)! : "";
  const parts: InspectionBoard["parts"] = [];
  if (files.length === 3) {
    origin(1, "schematic", project.sheets[0]!.origin.formatVersion);
    origin(2, "netlist", "E");
    // No layout expansion or copper graph construction. A pin match says
    // nothing about physical continuity or the age of an export.
    try {
      const sheet = importedForInspection(project, read(2));
      const pairs = pairBoard(sheet,board,"exact");
      const rev = result.snapshot.revision;
      const comparison = compareParts({sheet,revision:rev},{board,revision:rev});
      if (comparison.conflicts.length) warnings.add("component-mismatch");
      if (comparison.unknown.length) warnings.add("component-unknown");
      if (sheet.powerFlags?.length) warnings.add("power-markers-excluded");
      const refs = new Map(board.footprints.map(fp => [fp.ref,fp]));
      const logical = new Map(sheet.nets.map(n => [n.id,net(n.name)]));
      // Single-sheet source IDs contain a sheet path digest. Scope the
      // native UUID to this design without exceeding the opaque ID limit.
      const symbol = (id: string) => design + ":symbol:" + id.split(":").at(-1);
      for (const part of sheet.parts) {
        parts.push({ id: symbol(part.id), footprint: key(refs.get(part.ref)!), pins: part.pins.map(p => ({
          id: design + ":" + p.id, number: p.number, net: logical.get(p.net)!,
          occurrences: (p.occurrences ?? [p.id]).map(k => design + ":" + k),
          pads: pairs.onBoard(p).map(key),
        })) });
      }
    } catch { throw new ProjectError("Unverified single-sheet export or board terminal mismatch"); }
  }
  return inspectionBoard({
    id: design, silk:silk?.marks ?? [], thickness: board.thickness, warnings: [...warnings],
    correspondence: files.length === 3 ? "terminal-match" : "board-only", nets, parts,
    footprints: board.footprints.map(f => ({
      id: key(f), ref: f.ref ?? "", value: f.value ?? "", layer: f.layer, at: xy(f.anchor), angle: f.angle,
      placeholder: isMountingPlaceholder(f),
      mechanical: !!f.pads.length && f.pads.every(p => p.type === "np_thru_hole" && !p.pin && !p.net),
      pads: f.pads.map(p => ({
        id: key(p), number: p.pin, net: net(p.net), type: p.type, shape: p.padstack ? "unsupported" : p.shape, layers: p.layers,
        at: xy(p.centre), angle: p.angle, width: p.width, height: p.height, drill: drill(p.drill),
        ratio: p.roundRectRatio ?? null,
      })),
    })),
    traces: board.traces.map(t => ({ id: key(t), net: net(t.net), layer: t.layer, width: t.width,
      start: xy(t.start), mid: t.mid && xy(t.mid), end: xy(t.end) })),
    vias: board.vias.map(v => ({ id: key(v), net: net(v.net), at: xy(v.centre),
      diameter: v.diameter, layers: v.layers, type: v.type, drill: drill(v.drill) })),
    zones: board.zones.map(z => ({ id: key(z), net: net(z.net), layers: z.layers, keepout: z.keepout,
      outlines: z.outlines.map(r => r.map(xy)), fills: z.fills.map(f => ({layer:f.layer,points:f.points.map(xy)})) })),
    outlines: board.outlines.map(o => ({id:key(o), kind:o.kind, points:o.points.map(xy)})),
  });
}

export async function inspectProject(manifest: Uint8Array, resources: Files, ticket?: Request, signal?: AbortSignal) {
  signal?.throwIfAborted();
  check(manifest.length <= 256*1024, "Oversized inspection manifest");
  const bytes = Uint8Array.from(manifest);
  const input = inspectionManifest(parse(bytes));
  ticket ??= request(input.product,0,0);
  check(ticket.project === input.product, "Wrong inspection project");
  let budget = totalLimit;
  const copies = new Map<string,Uint8Array>();
  const files = input.boards.flatMap(b => b.files);
  for (const {path} of files) {
    const file = resources.get(path);
    check(file, "Missing inspection resource");
    check(file.length <= resourceLimit && (budget -= file.length) >= 0, "Oversized inspection input");
    copies.set(path, Uint8Array.from(file));
  }
  const origins: Origin[] = [{source:sourceId("manifest"),hash:await checksum(bytes),format:"inspection",formatVersion:"3"}];
  for (const file of files) {
    signal?.throwIfAborted();
    check(file.hash === await checksum(copies.get(file.path)!), "Inspection resource hash mismatch");
  }
  const boards = [];
  for (const row of input.boards) {
    signal?.throwIfAborted();
    boards.push(await convert(ticket,row,copies,origins));
  }
  checkAssembly(boards,input.assembly);
  const data = {version:3, revision:await revision(ticket,origins), origins, boards, assembly:input.assembly};
  const view = await readPortable({...data,hash:await checksum(encode(data))});
  signal?.throwIfAborted();
  check(view.version === 3, "Unexpected view version");
  return view;
}
