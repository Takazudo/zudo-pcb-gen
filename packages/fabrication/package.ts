// Node-only. A trusted host keeps the detached receipt separately from
// replaceable files. Hashes establish integrity, not signer identity.
import assert from "node:assert/strict";
import { checkBuild, validateArtifacts } from "./evidence.ts";
import { sha } from "./reviewed.ts";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Mode } from "./jlcpcb.ts";

export { sha };
export type Context = Readonly<{ route: string; profile: string; mode: Mode; version: string; build: string }>;
export type Receipt = Readonly<Context & { manifest: string }>;
const sources = {
  connectivity: "route.json", clearance: "route.json", erc: "erc.json", drc: "drc.json",
  parity: "drc.json", netlist: "logic.net", cam: "readback.json", profile: "preflight.json", assembly: "cpl.csv",
};
export type Check = keyof typeof sources;
export type Files = Map<string, Uint8Array>;

function inventory(files: Files) {
  if (files.size > 24) throw Error("Oversized package");
  return [...files.keys()].sort().map(name => {
    const data = files.get(name)!;
    if (!/^[\w-][\w.-]*$/.test(name) || name === "manifest.json" || !data.byteLength || data.byteLength > 4_194_304) throw Error("Invalid artifact");
    return { name, bytes: data.byteLength, sha256: sha(data) };
  });
}

export function verify(receipt: Receipt | Omit<Receipt, "build">, current: Context, files: Files) {
  const manifest = files.get("manifest.json");
  if (!manifest || manifest.byteLength > 65_536 || sha(manifest) !== receipt.manifest) throw Error("Missing or altered manifest");
  const doc = JSON.parse(new TextDecoder().decode(manifest));
  for (const key of ["route", "profile", "mode", "version"] as const) {
    if (!current[key] || receipt[key] !== current[key] || doc.context[key] !== current[key]) throw Error("Stale " + key);
  }
  if (![1, 2].includes(doc.schema) || doc.approved !== false || !["bare", "economic"].includes(current.mode) ||
      !/^10\.0\.\d+$/.test(current.version)) throw Error("Invalid inspection context");
  const { mode, profile, route, version } = current;
  const build = checkBuild(version, current.build);
  if (doc.schema === 2) {
    if (!("build" in receipt) || receipt.build !== build) throw Error("Stale build");
    assert.deepEqual(doc.context, { mode, profile, route, version, build });
  } else {
    // Legacy receipts lack the suffix. Always require a separately sourced
    // full build in current and check the old exports against it below.
    if ("build" in receipt) throw Error("Unexpected legacy build");
    assert.deepEqual(doc.context, { mode, profile, route, version });
  }
  const required = Object.entries(sources).filter(([k]) => k !== "assembly" || current.mode === "economic");
  const outputs = new Map(files);
  outputs.delete("manifest.json");
  if (JSON.stringify(inventory(outputs)) !== JSON.stringify(doc.files)) throw Error("Artifact inventory changed");
  for (const [name, source] of required) {
    const entry = doc.evidence[name];
    if (entry?.status !== "passed" || entry.route !== current.route || entry.file !== source || !outputs.has(source))
      throw Error("Missing, stale or failed " + name);
  }
  assert.deepEqual(Object.keys(doc.evidence).sort(), required.map(([key]) => key).sort());
  validateArtifacts(current, outputs);
  return { inspectionComplete: true, approved: false as const };
}

export async function writePackage(directory: string, context: Context, evidence: Record<string, unknown>, files: Files) {
  const manifest = JSON.stringify({ schema: 2, approved: false, context, evidence, files: inventory(files) }, null, 2) + "\n";
  const receipt = Object.freeze({ ...context, manifest: sha(manifest) });
  const entries: Files = new Map();
  for (const [name, bytes] of files) entries.set(name, Uint8Array.from(bytes));
  entries.set("manifest.json", Buffer.from(manifest));
  verify(receipt, receipt, entries);
  await mkdir(directory); // Never reuse a stale or partial run.
  for (const [name, bytes] of entries) await writeFile(join(directory, name), bytes, { flag: "wx" });
  const disk: Files = new Map();
  for (const name of await readdir(directory)) disk.set(name, await readFile(join(directory, name)));
  verify(receipt, receipt, disk);
  return receipt;
}
