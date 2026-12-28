// Independent, strict readback of the KiCad 10 X2 and metric drill subset
// emitted for the two reviewed recipes. No inference from net labels alone.
import { mmToNm } from "../contracts/index.ts";
import type { Board } from "../kicad/index.ts";
import type { Layout } from "../board-generator/index.ts";

const plots = [
  ["F_Cu.gtl", "Copper,L1,Top"], ["B_Cu.gbl", "Copper,L2,Bot"],
  ["F_Mask.gts", "SolderMask,Top"], ["B_Mask.gbs", "SolderMask,Bot"],
  ["F_Silkscreen.gto", "Legend,Top"], ["B_Silkscreen.gbo", "Legend,Bot"],
  ["Edge_Cuts.gm1", "Profile"],
] as const;
type XY = readonly [number, number];
const xy = ({ x, y }: { x: number; y: number }): XY => [x, y];
type Aperture = readonly [string, number, number];
type Flash = readonly [string, string, XY, Aperture];
type Line = readonly [string, XY, XY, number];

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw Error("CAM mismatch in " + label);
}

function equalRows(actual: unknown[], expected: unknown[], label: string) {
  const key = (rows: unknown[]) => JSON.stringify(rows.map(row => JSON.stringify(row)).sort());
  check(key(actual) === key(expected), label);
}

export function camNames(project: string) {
  return [...plots.map(([suffix]) => project + "-" + suffix), project + "-job.gbrjob", project + ".drl"];
}

function plot(lines: string[], purpose: string, project: string, guid: string, version: string) {
  const mask = purpose.startsWith("SolderMask");
  const profile = purpose === "Profile";
  const fn = profile ? "Profile,NP" : purpose.replace("SolderMask", "Soldermask");
  const polarity = mask ? "Negative" : "Positive";
  const commands = lines.filter(s => s !== "G04 APERTURE LIST*" && s !== "G04 APERTURE END LIST*");
  let i = 0;
  check(commands[i++] === "%TF.GenerationSoftware,KiCad,Pcbnew," + version + "*%" &&
    /^%TF\.CreationDate,\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)\*%$/.test(commands[i++]!) &&
    commands[i++] === "%TF.ProjectId," + project + "," + guid + ",rev?*%" &&
    commands[i++] === "%TF.SameCoordinates,Original*%" &&
    commands[i++] === "%TF.FileFunction," + fn + "*%" &&
    (profile || commands[i++] === "%TF.FilePolarity," + polarity + "*%") &&
    commands[i++] === "%FSLAX46Y46*%" &&
    commands[i++] === "G04 Gerber Fmt 4.6, Leading zero omitted, Abs format (unit mm)*" &&
    /^G04 Created by KiCad \(PCBNEW ([^ )]+)\) date \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\*$/.exec(commands[i++]!)?.[1] === version &&
    commands[i++] === "%MOMM*%" &&
    commands[i++] === "%LPD*%" && commands[i++] === "G01*" && commands.pop() === "M02*", purpose + " header");
  const apertures = new Map<string, Aperture>();
  let tool: Aperture | undefined, net = "", owner = "", last: XY | undefined;
  const flashes: Flash[] = [], strokes: Line[] = [];
  for (const s of commands.slice(i)) {
    if (/^%TA\.AperFunction,(SMDPad,CuDef|ViaPad|Conductor|Profile)\*%$/.test(s)) continue;
    if (s === "%TD*%") { net = ""; owner = ""; continue; }
    const add = /^%ADD([1-9]\d{1,2})([CR]),([\d.]+)(?:X([\d.]+))?\*%$/.exec(s);
    if (add) {
      check(!apertures.has(add[1]!) && (add[2] === "R") === !!add[4], "aperture definition");
      apertures.set(add[1]!, [add[2]!, mmToNm(add[3]!), mmToNm(add[4] ?? add[3]!)]);
      continue;
    }
    const select = /^D([1-9]\d{1,2})\*$/.exec(s);
    if (select) {
      tool = apertures.get(select[1]!);
      check(tool, "aperture selection");
      continue;
    }
    const attr = /^%TO\.([NPC]),([A-Z0-9/,]+)\*%$/.exec(s);
    if (attr) {
      check(attr[1] === "N" ? /^\/[A-Z]+$/.test(attr[2]!) :
        attr[1] === "P" ? /^[A-Z]+\d+,\d+$/.test(attr[2]!) : /^[A-Z]+\d+$/.test(attr[2]!), "object attribute");
      if (attr[1] === "N") net = attr[2]!;
      else owner = attr[1] + "," + attr[2];
      continue;
    }
    const move = /^X(-?\d{1,10})Y(-?\d{1,10})D0([123])\*$/.exec(s);
    check(move && tool, purpose + " command");
    const point: XY = [Number(move[1]), -Number(move[2])];
    if (move[3] === "3") flashes.push([net, owner, point, tool]);
    if (move[3] === "1") {
      check(last && tool[0] === "C", "line aperture or start");
      strokes.push([net, last, point, tool[1]]);
    }
    last = point;
  }
  return { flashes, strokes, polarity };
}

function drill(commands: string[], version: string) {
  check(commands.shift() === "M48" &&
    /^; DRILL file KiCad (\S+) date \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.exec(commands.shift()!)?.[1] === version &&
    commands.shift() === "; FORMAT={-:-/ absolute / metric / decimal}" &&
    /^; #@! TF\.CreationDate,\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/.test(commands.shift()!) &&
    commands.shift() === "; #@! TF.GenerationSoftware,Kicad,Pcbnew," + version &&
    commands.shift() === "; #@! TF.FileFunction,MixedPlating,1,2" &&
    commands.shift() === "FMAT,2" && commands.shift() === "METRIC" && commands.pop() === "M30", "drill header");
  const tools = new Map<string, number>();
  let i = 0;
  while (commands[i] === "; #@! TA.AperFunction,Plated,PTH,ViaDrill") {
    const tool = /^T(\d+)C([\d.]+)$/.exec(commands[++i]!);
    check(tool && !tools.has(tool[1]!), "plated via tool");
    tools.set(tool[1]!, mmToNm(tool[2]!));
    i++;
  }
  check(commands[i++] === "%" && commands[i++] === "G90" && commands[i++] === "G05", "drill mode");
  const hits = [];
  let size: number | undefined;
  for (const s of commands.slice(i)) {
    if (/^T\d+$/.test(s)) {
      size = tools.get(s.slice(1));
      check(size, "tool selection");
    } else {
      const hit = /^X(-?[\d.]+)Y(-?[\d.]+)$/.exec(s);
      check(size && hit, "drill hit");
      hits.push([size, mmToNm(hit[1]!), -mmToNm(hit[2]!)]);
    }
  }
  return hits;
}

type Reference = { board: Board; layout: Pick<Layout, "outline">; compilation: { circuit: { project: string } } };
export function readCam(data: Reference, files: ReadonlyMap<string, Uint8Array>, version: string) {
  const { board, compilation, layout } = data;
  const project = compilation.circuit.project;
  function read(name: string) {
    const bytes = files.get(project + name);
    check(bytes && bytes.length > 0 && bytes.length <= 4_194_304, name);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
      .replaceAll("\r\n", "\n").replace(/\n$/, "");
    check(!/[^\x20-\x7e\n]/.test(text), name + " encoding");
    return text;
  }
  const job = JSON.parse(read("-job.gbrjob"));
  const producer = job.Header.GenerationSoftware;
  const specs = job.GeneralSpecs;
  check(files.size === plots.length + 2 && specs.LayerNumber === 2 &&
    /^(divider|parallel)$/.test(project) && specs.ProjectId.Name === project && specs.ProjectId.Revision === "rev?" &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(specs.ProjectId.GUID) && mmToNm(String(specs.BoardThickness)) === board.thickness &&
    producer.Vendor === "KiCad" && producer.Application === "Pcbnew" &&
    /^10\.0\.\d+(\+\d+)?$/.test(producer.Version) && producer.Version === version && job.FilesAttributes.length === plots.length, "job");
  const [x, y] = [mmToNm(layout.outline.start[0]), mmToNm(layout.outline.start[1])];
  const [u, v] = [mmToNm(layout.outline.end[0]), mmToNm(layout.outline.end[1])];
  const edge: XY[] = [[x, y], [u, y], [u, v], [x, v], [x, y]];
  const pads = board.footprints.flatMap(fp => fp.pads.map(p => {
    const turn = p.angle % 180_000_000;
    const aperture: Aperture = [p.shape === "rect" ? "R" : "C", turn ? p.height : p.width, turn ? p.width : p.height];
    return { ref: fp.ref, p, aperture };
  }));
  for (const [suffix, purpose] of plots) {
    const { flashes, strokes, polarity } = plot(read("-" + suffix).split("\n"), purpose, project, specs.ProjectId.GUID, producer.Version);
    check(job.FilesAttributes.some((f: Record<string, unknown>) =>
      f.Path === project + "-" + suffix && f.FileFunction === purpose && f.FilePolarity === polarity), "job inventory");
    const expectedFlashes: Flash[] = [], expectedLines: Line[] = [];
    if (purpose.startsWith("Copper")) {
      const layer = suffix.startsWith("F") ? "F.Cu" : "B.Cu";
      if (layer === "F.Cu") for (const { ref, p, aperture } of pads)
        expectedFlashes.push([p.net, "P," + ref + "," + p.pin, xy(p.centre), aperture]);
      for (const via of board.vias)
        expectedFlashes.push([via.net, "", xy(via.centre), ["C", via.diameter, via.diameter]]);
      for (const t of board.traces.filter(t => t.layer === layer))
        expectedLines.push([t.net, xy(t.start), xy(t.end), t.width]);
    } else if (purpose === "SolderMask,Top") {
      for (const { ref, p, aperture } of pads) expectedFlashes.push(["", "C," + ref, xy(p.centre), aperture]);
    } else if (purpose === "Profile") {
      for (let i = 0; i < 4; i++) expectedLines.push(["", edge[i]!, edge[i + 1]!, 50_000]);
    } else if (purpose === "Legend,Top") {
      check(!flashes.length && strokes.length && strokes.every(s => s[3] === 150_000), "legend");
      continue; // No text, ink coverage or legibility inference.
    }
    equalRows(flashes, expectedFlashes, purpose + " flashes");
    equalRows(strokes, expectedLines, purpose + " strokes");
  }
  const hits = drill(read(".drl").split("\n"), version);
  equalRows(hits, board.vias.map(v => [v.drill!.width, v.centre.x, v.centre.y]), "via drilling");
  return { gerbers: plots.length, traces: board.traces.length, pads: pads.length, holes: hits.length,
    widthNm: u - x, heightNm: v - y };
}
