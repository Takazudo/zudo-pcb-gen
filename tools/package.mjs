import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyAssets } from "./policy.mjs";

const source = "tests/host/dist";
const files = new Map();
function collect(relative) {
  const path = join(source, relative);
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) collect(relative ? relative + "/" + name : name);
  } else if (!stat.isFile()) {
    throw new Error("Unexpected link or special file");
  } else if (relative !== "__zfb/routes.json") {
    files.set(relative, readFileSync(path));
  }
}
collect("");
if (files.has("LICENSE.zfb.txt")) throw new Error("Reserved notice path");
files.set("LICENSE.zfb.txt", readFileSync("node_modules/@takazudo/zfb/LICENSE"));
verifyAssets(files);

// Write the verified bytes only, without copying a directory or reusing stale output.
mkdirSync("artifacts", { recursive: true });
if (!lstatSync("artifacts").isDirectory()) throw new Error("Invalid staging directory");
const output = mkdtempSync("artifacts/probe-");
for (const [name, bytes] of files) {
  const path = join(output, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes, { flag: "wx" });
}
console.log(`Staged ${files.size} assets in ${output}`);
export { output };
