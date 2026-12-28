// Opt-in native integration for the two repository recipes only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkVersion, inspectSynthetic } from "../kicad/native.ts";
import { readCam } from "./cam.ts";
import { assemblyFiles, comparePositions, preflight, profiles, type Mode } from "./jlcpcb.ts";
import { sha, writePackage, type Check, type Files } from "./package.ts";
import { prepare, type Recipe } from "./recipes.ts";

const encode = (s: string) => Buffer.from(s, "utf8");
const json = (data: unknown) => encode(JSON.stringify(data, null, 2) + "\n");
const native = promisify(execFile);
const layers = "F.Cu,B.Cu,F.Mask,B.Mask,F.Silkscreen,B.Silkscreen,Edge.Cuts";
const expected = {
  divider: ["R1.1 /IN", "R1.2 /OUT", "R2.1 /OUT", "R2.2 /GND", "TP1.1 /IN", "TP2.1 /GND", "TP3.1 /OUT"],
  parallel: ["C4.1 /SIGNAL", "C4.2 /RETURN", "R8.1 /RETURN", "R8.2 /SIGNAL"],
};

async function exportCam(cli: string, version: string, pcb: string, inputs: Files, mode: Mode, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), "zudo-cam-"));
  try {
    const home = join(cwd, "home");
    const config = join(home, "config");
    const env = { HOME: home, USERPROFILE: home, LANG: "C.UTF-8", XDG_CACHE_HOME: join(home, "cache"),
      KICAD_CONFIG_HOME: config, XDG_CONFIG_HOME: config, KICAD10_3RD_PARTY: join(home, "thirdparty"),
      TMP: home, TEMP: home, TMPDIR: home, ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }) };
    const settings = join(config, "10.0");
    for (const dir of [settings, env.XDG_CACHE_HOME, env.KICAD10_3RD_PARTY]) await mkdir(dir, { recursive: true });
    for (const t of ["fp", "sym", "design-block"])
      await writeFile(join(settings, t + "-lib-table"), "(" + t.replace("-", "_") + "_lib_table (version 7))\n");
    const run = async (args: string[]) => (await native(cli, args, { cwd, env, signal,
      timeout: 90_000, maxBuffer: 1_048_576 })).stdout;
    assert.equal(checkVersion((await run(["version"])).trim()), version);
    const commands = [
      ["pcb", "export", "gerbers", "--layers", layers, "--precision", "6", "-o", "cam/", pcb],
      ["pcb", "export", "drill", "--format", "excellon", "--excellon-units", "mm", "-o", "cam/", pcb],
    ];
    if (mode === "economic") commands.push(
      ["pcb", "export", "pos", "--format", "csv", "--units", "mm", "--side", "front", "-o", "positions.csv", pcb]);
    for (const name of [pcb, pcb.replace(/\.kicad_pcb$/, ".kicad_pro")])
      await writeFile(join(cwd, name), inputs.get(name)!, { flag: "wx" });
    for (const args of commands) {
      const help = await run([...args.slice(0, 3), "--help"]);
      for (const flag of args.filter(s => s.startsWith("--"))) assert(help.includes(flag), flag);
      await run(args);
      assert.equal(sha(await readFile(join(cwd, pcb))), sha(inputs.get(pcb)!));
    }
    const files: Files = new Map();
    for (const entry of await readdir(join(cwd, "cam"), { withFileTypes: true })) {
      assert(entry.isFile() && /^[\w.-]+$/.test(entry.name));
      files.set(entry.name, await readFile(join(cwd, "cam", entry.name)));
    }
    return { commands, files, positions: mode === "economic" ? await readFile(join(cwd, "positions.csv")) : null };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function inspect(cli: string, name: Recipe, mode: Mode, directory: string, cancel?: AbortSignal) {
  const signal = AbortSignal.any([AbortSignal.timeout(300_000), ...(cancel ? [cancel] : [])]);
  const { candidate, incomplete, provenance, digest } = await prepare(name, signal);
  const { pcb, compilation, board } = candidate;
  assert.deepEqual(incomplete, []);
  const screening = preflight(board, mode);
  assert.deepEqual(screening.findings, []);
  const inputs: Files = new Map([...compilation.files, pcb].map(f => [f.name, encode(f.text)]));
  assert.equal(sha(inputs.get(pcb.name)!), provenance.output);
  const proof = await inspectSynthetic(cli, candidate.receipt.revision, name, inputs, { signal });
  assert.deepEqual(proof.erc.findings, []);
  assert.deepEqual(proof.drc.findings, []);
  assert.deepEqual(proof.differences, { missing: [], extra: [] });
  assert.deepEqual(proof.logic.terminals.map(t => t.ref + "." + t.pin + " " + t.net).sort(), expected[name]);
  assert.deepEqual(proof.logic.parts.map(p => [p.ref, p.value, p.footprint]).sort(),
    board.footprints.map(p => [p.ref, p.value, p.library]).sort());
  const context = { mode, route: digest, version: proof.version, profile: sha(json(profiles)) };
  const cam = await exportCam(cli, proof.version, pcb.name, inputs, mode, signal);
  const readback = readCam(candidate, cam.files, proof.version);
  const files = new Map(cam.files);
  const evidence: Partial<Record<Check, object>> = {};
  function passed(check: Check, file: string) { evidence[check] = { status: "passed", route: digest, file }; }
  files.set("route.json", json({ provenance, incomplete, layout: candidate.layout }));
  passed("clearance", "route.json");
  passed("connectivity", "route.json");
  files.set("readback.json", json(readback));
  passed("cam", "readback.json");
  files.set("preflight.json", json(screening));
  passed("profile", "preflight.json");
  for (const a of proof.artifacts) {
    assert.equal(a.status, 0);
    assert.equal(sha(a.bytes), a.generated.outputHash);
    if (["erc.json", "drc.json", "logic.net"].includes(a.name)) files.set(a.name, a.bytes);
  }
  passed("erc", "erc.json");
  passed("drc", "drc.json");
  passed("parity", "drc.json");
  passed("netlist", "logic.net");
  files.set("native.json", json({
    inputs: [...inputs].map(([file, bytes]) => [file, sha(bytes)]),
    checks: proof.artifacts.map(({ generated, args, name, status }) => ({ name, args, generated, status })),
    ignored: { erc: proof.erc.ignored, drc: proof.drc.ignored },
    nativePositionHash: cam.positions && sha(cam.positions),
    exports: cam.commands.map(args => ({ args, status: 0 })),
  }));
  if (mode === "economic") {
    assert(cam.positions);
    const assembly = assemblyFiles(board);
    comparePositions(board, cam.positions, assembly);
    const { bom, cpl, excluded } = assembly;
    files.set("positions.csv", cam.positions);
    files.set("bom.csv", encode(bom));
    files.set("cpl.csv", encode(cpl));
    files.set("excluded.json", json(excluded));
    passed("assembly", "cpl.csv");
  }
  signal.throwIfAborted();
  const receipt = await writePackage(directory, context, evidence, files);
  signal.throwIfAborted();
  return { receipt, readback, unresolved: screening.unresolved, approved: false };
}
