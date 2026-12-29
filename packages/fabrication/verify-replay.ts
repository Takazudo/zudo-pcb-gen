// Offline check of a completed pair of synthetic runs. Keep the original
// stdout outside the package tree and provide the build independently.
import assert from "node:assert/strict";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { prepareReplay } from "./replay.ts";
import type { Files } from "./package.ts";

async function read(path: string, limit: number) {
  const stat = await lstat(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= limit, "Expected a bounded regular file");
  return readFile(path);
}

const [root, log, version, build] = process.argv.slice(2);
if (!root || !log || !version || !build || process.argv.length !== 6)
  throw Error("Pass the run directory, detached stdout, trusted release and full build");
const location = relative(await realpath(root), await realpath(log));
assert(isAbsolute(location) || location.startsWith(".." + sep), "Keep receipts outside the package tree");
const lines = (await read(log, 65_536)).toString("utf8").trimEnd().split(/\r?\n/);
assert.equal(lines.length, 3, "Expected both receipts and completion");
assert.equal(lines[2], "Synthetic inspection complete. Approval blocked.");
const results = [];
for (const [index, name] of (["divider", "parallel"] as const).entries()) {
  const record = JSON.parse(lines[index]!);
  assert.equal(record.name, name);
  assert.equal(record.approved, false);
  const replay = await prepareReplay(name, version, build);
  const directory = join(root, name);
  assert((await lstat(directory)).isDirectory(), "Expected a package directory");
  const names = await readdir(directory);
  assert(names.length <= 25, "Oversized package");
  const files: Files = new Map();
  for (const file of names)
    files.set(file, await read(join(directory, file), file === "manifest.json" ? 65_536 : 4_194_304));
  const result = replay(record.receipt, files);
  // Prove every single omission and byte change fails with the same
  // detached receipt, including damage to the manifest itself.
  for (const [key, bytes] of files) {
    const changed = new Map(files);
    changed.delete(key);
    assert.throws(() => replay(record.receipt, changed), /manifest|inventory/);
    const damaged = Uint8Array.from(bytes);
    damaged[0] = damaged[0]! ^ 1;
    changed.set(key, damaged);
    assert.throws(() => replay(record.receipt, changed), /manifest|inventory/);
  }
  results.push({ name, ...result, artifacts: files.size - 1, rejected: 2 * files.size });
}
console.log(JSON.stringify(results));
