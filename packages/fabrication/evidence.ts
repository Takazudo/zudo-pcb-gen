// Revalidate independently at the receipt boundary. Producer claims, an
// internally consistent file table and exit code zero alone are insufficient.
import assert from "node:assert/strict";
import { digest, sourceId } from "../contracts/index.ts";
import { board } from "../kicad/board.ts";
import { compareTerminals, netlist, parse, readReport } from "../kicad/index.ts";
import { atomAt, need } from "../kicad/sexpr.ts";
import { camNames, readCam } from "./cam.ts";
import { comparePositions, preflight, profiles, type Mode } from "./jlcpcb.ts";
import type { Context, Files } from "./package.ts";
import { jsonHash, reviewedSource, sha, type Recipe } from "./reviewed.ts";

// The plain CLI and ERC/DRC use the release. Manufacturing plots and
// the schematic netlist retain the build suffix, e.g. 10.0.9+1.
export function checkBuild(version: string, build: string) {
  if (typeof build !== "string" || !/^10\.0\.\d+(?:\+\d+)?$/.test(build) || build.split("+")[0] !== version)
    throw Error("KiCad release and build mismatch");
  return build;
}

export function cliBuild(version: string, about: string) {
  const lines = about.split(/\r?\n/).filter(s => s.startsWith("Version:"));
  const build = lines.length === 1 && /^Version: (\S+), release build$/.exec(lines[0]!)?.[1];
  if (!build) throw Error("Missing or ambiguous KiCad release build");
  return checkBuild(version, build);
}

export function checkNetlistTool(bytes: Uint8Array, build: string) {
  const tool = need(need(parse(bytes), "design"), "tool");
  const producer = atomAt(tool);
  if (tool.items.length !== 1 || !producer.quoted || producer.value !== "Eeschema " + build)
    throw Error("Netlist producer mismatch");
}

const layers = "F.Cu,B.Cu,F.Mask,B.Mask,F.Silkscreen,B.Silkscreen,Edge.Cuts";
export function exportCommands(pcb: string, mode: Mode) {
  const commands = [
    ["pcb", "export", "gerbers", "--layers", layers, "--precision", "6", "-o", "cam/", pcb],
    ["pcb", "export", "drill", "--format", "excellon", "--excellon-units", "mm", "-o", "cam/", pcb],
  ];
  if (mode === "economic") commands.push(
    ["pcb", "export", "pos", "--format", "csv", "--units", "mm", "--side", "front", "-o", "positions.csv", pcb]);
  return commands;
}

export function profileDigest(mode: Mode) {
  const assumptions = { material: "FR4", copperOz: 1, layers: 2, outline: "routed", mask: "green", finish: "lead-free HASL" };
  return jsonHash({ mode, assumptions, fabrication: profiles.bare, assembly: mode === "economic" ? profiles.economic : null });
}

function expectedChecks(project: Recipe, version: string, manifest: string, files: Files) {
  const sch = project + ".kicad_sch", pcb = project + ".kicad_pcb";
  const common = ["--format", "json", "--severity-all", "--exit-code-violations"];
  function record(name: string, args: string[], mediaType: string, artifact = name) {
    return { name, args, status: 0, generated: {
      input: { project, epoch: 1, sequence: 1, manifest }, version, producer: "kicad-cli", mediaType,
      optionsHash: jsonHash(args), outputHash: sha(files.get(artifact)!),
    } };
  }
  return [
    record("erc.json", ["sch", "erc", ...common, "-o", "erc.json", sch], "application/json"),
    record("drc.json", ["pcb", "drc", "--schematic-parity", ...common, "-o", "drc.json", pcb], "application/json"),
    record("logic.net", ["sch", "export", "netlist", "--format", "kicadsexpr", "-o", "logic.net", sch], "text/plain"),
    record("svg/" + project + ".svg", ["sch", "export", "svg", "--exclude-drawing-sheet", "-o", "svg/", sch],
      "image/svg+xml", "sheet.svg"),
  ];
}

export function validateArtifacts(current: Context, files: Files) {
  const { mode, version } = current;
  const build = checkBuild(version, current.build);
  const text = (name: string) => new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(files.get(name));
  const read = (name: string) => JSON.parse(text(name));
  const route = read("route.json");
  const project: Recipe = route.provenance.input.project;
  const { pin } = reviewedSource(project);
  assert.equal(jsonHash(route), pin.route, "Route or layout differs from the reviewed recipe");
  assert.equal(jsonHash(route.provenance), current.route);
  assert.deepEqual(route.incomplete, []);
  assert.equal(current.profile, profileDigest(mode), "Unrecognized profile digest");

  const pcb = project + ".kicad_pcb", sch = project + ".kicad_sch";
  const plots = camNames(project);
  const required = [pcb, "sheet.svg", "native.json", "route.json", "readback.json", "preflight.json",
    "erc.json", "drc.json", "logic.net", ...plots];
  if (mode === "economic") required.push("bom.csv", "cpl.csv", "positions.csv", "excluded.json");
  assert.deepEqual([...files.keys()].sort(), required.sort(), "Unexpected package inventory");

  const native = read("native.json");
  assert.equal(jsonHash(native.inputs), pin.inputs, "Native input inventory differs from reviewed files");
  const inputs = new Map<string, string>(native.inputs);
  const bytes = files.get(pcb)!;
  assert.equal(sha(bytes), route.provenance.output);
  assert.equal(sha(bytes), inputs.get(pcb));
  const origin = (file: string, format: string) => ({
    source: sourceId(file), hash: digest(inputs.get(file)!), format, formatVersion: format === "kicad_pcb" ? "20240108" : "20231120",
  });
  const layout = board({ root: parse(bytes), origin: origin(pcb, "kicad_pcb") }, []);
  assert.deepEqual(native.checks, expectedChecks(project, version, pin.manifest, files), "Native checks mismatch");
  assert.deepEqual(native.exports, exportCommands(pcb, mode).map(args => ({ args, status: 0 })), "Native exports mismatch");
  const svg = text("sheet.svg");
  assert.match(svg, /<svg\s[^]*<\/svg>\s*$/);
  // This SVG dialect names the generator but includes no KiCad version.
  assert.deepEqual(svg.match(/<desc\b[^>]*>Image generated by [^<]*<\/desc>/g), ["<desc>Image generated by Eeschema-SVG </desc>"],
    "SVG producer mismatch");
  const schematic = origin(sch, "kicad_sch");
  const sheets = new Map([[pin.sheet, schematic]]);
  const erc = readReport(files.get("erc.json")!, { kind: "erc", version, file: sch, status: 0, sheets, origin: schematic });
  const drc = readReport(files.get("drc.json")!, { kind: "drc", version, file: pcb, status: 0, sheets, origin: origin(pcb, "kicad_pcb") });
  assert.deepEqual(erc.findings, []);
  assert.deepEqual(drc.findings, []);
  assert.deepEqual(native.ignored, { erc: erc.ignored, drc: drc.ignored });
  checkNetlistTool(files.get("logic.net")!, build);
  const logic = netlist(files.get("logic.net")!);
  assert.deepEqual(compareTerminals(layout, logic), { missing: [], extra: [] });
  assert.deepEqual(logic.parts.map(p => [p.ref, p.value, p.footprint]).sort(),
    layout.footprints.map(p => [p.ref, p.value, p.library]).sort());

  const screening = preflight(layout, mode);
  assert.deepEqual(screening.findings, []);
  assert.deepEqual(read("preflight.json"), screening, "Effective profile or review status mismatch");
  const cam = new Map(plots.map(name => [name, files.get(name)!]));
  const measured = readCam({ board: layout, layout: route.layout, compilation: { circuit: { project } } }, cam, build);
  assert.deepEqual(read("readback.json"), measured, "CAM summary mismatch");
  if (mode === "economic") {
    const positions = files.get("positions.csv")!;
    assert.equal(native.nativePositionHash, sha(positions));
    comparePositions(layout, positions, { bom: text("bom.csv"), cpl: text("cpl.csv"), excluded: read("excluded.json") });
  } else assert.equal(native.nativePositionHash, null);
}
