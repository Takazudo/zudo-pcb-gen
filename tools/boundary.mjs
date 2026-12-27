import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";
import { checkInventory } from "./policy.mjs";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
}

// Inspect staged bytes independently of local changes. Never echo suspect data.
const staged = git("ls-files", "--stage", "-z");
const index = new Map();
for (const entry of staged) {
  const [mode, hash, stage] = entry.split("\t")[0].split(" ");
  const path = entry.slice(entry.indexOf("\t") + 1);
  if (!/^100(644|755)$/.test(mode) || stage !== "0") throw new Error("Unexpected Git entry");
  index.set(path, execFileSync("git", ["cat-file", "blob", hash]));
}
checkInventory(index);
const working = new Map();
const paths = git("ls-files", "-z", "--cached", "--others", "--exclude-standard");
for (const path of paths) {
  if (!lstatSync(path).isFile()) throw new Error("Expected regular source file");
  working.set(path, readFileSync(path));
}
checkInventory(working);
console.log(`Checked ${staged.length} index entries and ${paths.length} working files`);
