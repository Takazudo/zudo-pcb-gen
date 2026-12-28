import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { inspect } from "./native.ts";
import { sha, verify, writePackage, type Files, type Receipt } from "./package.ts";
import type { Recipe } from "./recipes.ts";

// Exercise the writer with freshly measured synthetic bytes. Every case
// gets a new file inventory and hashes, so the reason for rejection must
// be the underlying evidence. No native command runs on modified data.
async function controls(dir: string, name: Recipe, receipt: Receipt) {
  const files: Files = new Map();
  for (const key of await readdir(dir)) files.set(key, await readFile(join(dir, key)));
  const manifest = JSON.parse(Buffer.from(files.get("manifest.json")!).toString());
  const { context, evidence } = manifest;
  assert.deepEqual(verify(receipt, context, files), { approved: false, inspectionComplete: true });
  const otherBuild = context.build === context.version ? context.version + "+1" : context.version;
  assert.throws(() => verify(receipt, { ...context, build: otherBuild }, files), /Stale build/);
  files.delete("manifest.json");
  const scratch = join(dir, "unexpected");
  const text = (key: string) => Buffer.from(files.get(key)!).toString();
  let count = 0;
  async function reject(key: string, value: string, reason: RegExp) {
    assert.notEqual(text(key), value);
    const changed = new Map(files).set(key, Buffer.from(value));
    await assert.rejects(writePackage(scratch, context, evidence, changed), reason);
    count++;
  }
  await assert.rejects(writePackage(scratch, { ...context, profile: sha("other") }, evidence, files), /profile digest/);
  count++;
  const native = JSON.parse(text("native.json"));
  const invalid = (changes: object, reason: RegExp) => reject("native.json", JSON.stringify({ ...native, ...changes }), reason);
  await invalid({ inputs: native.inputs.slice(1) }, /input inventory/);
  await invalid({ checks: native.checks.slice(0, -1) }, /checks mismatch/);
  await invalid({ exports: [] }, /exports mismatch/);
  await invalid({ exports: [...native.exports, native.exports[0]] }, /exports mismatch/);
  for (const command of native.exports) {
    const failed = native.exports.map((c: object) => c === command ? { ...c, status: 5 } : c);
    await invalid({ exports: failed }, /exports mismatch/);
  }
  const stale = structuredClone(native.checks);
  stale[0].generated.input.manifest = sha("earlier");
  await invalid({ checks: stale }, /checks mismatch/);
  const screening = JSON.parse(text("preflight.json"));
  screening.profile.version = "earlier";
  await reject("preflight.json", JSON.stringify(screening), /Effective profile/);
  const readback = JSON.parse(text("readback.json"));
  await reject("readback.json", JSON.stringify({ ...readback, holes: 99 }), /CAM summary/);
  const plot = name + "-F_Cu.gtl";
  await reject(plot, text(plot).replace("rev?*%", "rev?*%%LMX*%"), /CAM mismatch/);
  await reject(plot, text(plot).replace("0.320000", "0.310000"), /CAM mismatch/);
  // Keep the base release and vary only the build. Exercise both producer
  // annotations separately, even for an empty drill file.
  const drill = name + ".drl", job = name + "-job.gbrjob";
  const metadata = JSON.parse(text(job));
  metadata.Header.GenerationSoftware.Version = otherBuild;
  await reject(job, JSON.stringify(metadata), /CAM mismatch in job/);
  for (const [key, prefix] of [
    [plot, "KiCad,Pcbnew,"], [plot, "PCBNEW "],
    [drill, "DRILL file KiCad "], [drill, "Kicad,Pcbnew,"],
  ] as const) {
    await reject(key, text(key).replace(prefix + context.build, prefix + otherBuild), /CAM mismatch/);
  }
  for (const [key, output, from, to, reason] of [
    ["logic.net", "logic.net", "Eeschema " + context.build, "Eeschema " + otherBuild, /Netlist producer mismatch/],
    ["sheet.svg", "svg/" + name + ".svg", "Eeschema-SVG ", "Eeschema-SVG " + otherBuild, /SVG producer mismatch/],
  ] as const) {
    const bytes = Buffer.from(text(key).replace(from, to));
    const checks = structuredClone(native.checks);
    const generated = checks.find((item: { name: string }) => item.name === output).generated;
    assert.notEqual(generated.outputHash, sha(bytes));
    generated.outputHash = sha(bytes);
    const changed = new Map(files).set(key, bytes)
      .set("native.json", Buffer.from(JSON.stringify({ ...native, checks })));
    await assert.rejects(writePackage(scratch, context, evidence, changed), reason);
    count++;
  }
  if (context.mode === "economic") {
    await reject("bom.csv", text("bom.csv").replace("Comment", "Quantity"), /Assembly header/);
    await reject("cpl.csv", text("cpl.csv").replace("Mid X,Mid Y", "Mid Y,Mid X"), /Assembly header/);
    const positions = Buffer.from(text("positions.csv").replace("117.000000", "118.000000"));
    assert.notEqual(sha(positions), native.nativePositionHash);
    const mismatched = new Map(files).set("positions.csv", positions)
      .set("native.json", Buffer.from(JSON.stringify({ ...native, nativePositionHash: sha(positions) })));
    await assert.rejects(writePackage(scratch, context, evidence, mismatched), /placement mismatch/);
    count++;
  }
  assert(!(await readdir(dir)).includes("unexpected"));
  return count;
}

const [cli, directory] = process.argv.slice(2);
if (!cli || !directory || process.argv.length !== 4) throw Error("Pass an authorized absolute kicad-cli path and a new directory");
await mkdir(directory);
for (const name of ["divider", "parallel"] as const) {
  const dir = join(directory, name);
  const result = await inspect(cli, name, name === "divider" ? "economic" : "bare", dir);
  const rejected = await controls(dir, name, result.receipt);
  console.log(JSON.stringify({ name, ...result, rejected }));
}
console.log("Synthetic inspection complete. Approval blocked.");
