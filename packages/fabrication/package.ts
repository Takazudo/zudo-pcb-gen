// Node-only. A trusted host keeps the detached receipt separately from
// replaceable files. Hashes establish integrity, not signer identity.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Mode } from "./jlcpcb.ts";

export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export type Context = Readonly<{ route: string; profile: string; mode: Mode; version: string }>;
export type Receipt = Readonly<Context & { manifest: string }>;
const sources = {
  connectivity: "route.json", clearance: "route.json", erc: "erc.json", drc: "drc.json",
  parity: "drc.json", netlist: "logic.net", cam: "readback.json", profile: "preflight.json", assembly: "cpl.csv",
};
export type Check = keyof typeof sources;
export type Files = Map<string, Uint8Array>;

function inventory(files: Files) {
  return [...files.keys()].sort().map(name => {
    const data = files.get(name)!;
    if (!/^[\w-][\w.-]*$/.test(name) || name === "manifest.json" || !data.byteLength) throw Error("Invalid artifact");
    return { name, bytes: data.byteLength, sha256: sha(data) };
  });
}

export function verify(receipt: Receipt, current: Context, files: Files) {
  const manifest = files.get("manifest.json");
  if (!manifest || sha(manifest) !== receipt.manifest) throw Error("Missing or altered manifest");
  const doc = JSON.parse(new TextDecoder().decode(manifest));
  for (const key of ["route", "profile", "mode", "version"] as const) {
    if (!current[key] || receipt[key] !== current[key] || doc.context[key] !== current[key]) throw Error("Stale " + key);
  }
  if (doc.schema !== 1 || doc.approved !== false || !["bare", "economic"].includes(current.mode) ||
      !/^10\.0\.\d+$/.test(current.version)) throw Error("Invalid inspection context");
  const required = Object.entries(sources).filter(([k]) => k !== "assembly" || current.mode === "economic");
  const outputs = new Map(files);
  outputs.delete("manifest.json");
  if (JSON.stringify(inventory(outputs)) !== JSON.stringify(doc.files)) throw Error("Artifact inventory changed");
  for (const [name, source] of required) {
    const entry = doc.evidence[name];
    if (entry?.status !== "passed" || entry.route !== current.route || entry.file !== source || !outputs.has(source))
      throw Error("Missing, stale or failed " + name);
  }
  const read = (name: string) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(outputs.get(name)));
  const route = read("route.json");
  assert.equal(sha(JSON.stringify(route.provenance)), current.route);
  assert.deepEqual(route.incomplete, []);
  const project = route.provenance.input.project;
  const preflight = read("preflight.json");
  assert.equal(preflight.mode, current.mode);
  assert.deepEqual(preflight.findings, []);
  assert.equal(preflight.approved, false);
  const native = read("native.json");
  assert.equal(new Map(native.inputs).get(project + ".kicad_pcb"), route.provenance.output);
  for (const name of ["erc.json", "drc.json", "logic.net"]) {
    const check = native.checks.find((c: { name: string }) => c.name === name);
    assert.equal(check.status, 0);
    assert.equal(check.generated.version, current.version);
    assert.equal(check.generated.outputHash, sha(outputs.get(name)!));
    assert.equal(check.generated.optionsHash, sha(JSON.stringify(check.args)));
    if (name === "drc.json") assert(check.args.includes("--schematic-parity"));
  }
  const drc = read("drc.json");
  for (const field of ["violations", "unconnected_items", "schematic_parity"]) assert.deepEqual(drc[field], []);
  const erc = read("erc.json");
  assert.equal(erc.sheets.length, 1);
  assert.deepEqual(erc.sheets[0].violations, []);
  assert.equal(read("readback.json").gerbers, 7);
  for (const suffix of ["-F_Cu.gtl", "-B_Cu.gbl", "-F_Mask.gts", "-B_Mask.gbs", "-F_Silkscreen.gto",
    "-B_Silkscreen.gbo", "-Edge_Cuts.gm1", "-job.gbrjob", ".drl"])
    if (!outputs.has(project + suffix)) throw Error("Missing " + suffix);
  for (const name of ["bom.csv", "cpl.csv", "excluded.json", "positions.csv"])
    if (outputs.has(name) !== (current.mode === "economic")) throw Error("Wrong assembly inventory");
  if (current.mode === "economic") assert.equal(native.nativePositionHash, sha(outputs.get("positions.csv")!));
  return { inspectionComplete: true, approved: false as const };
}

export async function writePackage(directory: string, context: Context, evidence: Record<string, unknown>, files: Files) {
  const manifest = JSON.stringify({ schema: 1, approved: false, context, evidence, files: inventory(files) }, null, 2) + "\n";
  const receipt = Object.freeze({ ...context, manifest: sha(manifest) });
  const entries = new Map(files).set("manifest.json", Buffer.from(manifest));
  verify(receipt, context, entries);
  await mkdir(directory); // Never reuse a stale or partial run.
  for (const [name, bytes] of entries) await writeFile(join(directory, name), bytes, { flag: "wx" });
  const disk: Files = new Map();
  for (const name of await readdir(directory)) disk.set(name, await readFile(join(directory, name)));
  verify(receipt, context, disk);
  return receipt;
}
