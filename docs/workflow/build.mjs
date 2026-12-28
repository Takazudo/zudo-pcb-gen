import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyExamples } from "./examples.mjs";

const rows = await verifyExamples();
const host = join(mkdtempSync(join(tmpdir(), "pcb-guide-")), "guide");
console.log("Local circuit-doc project", host);
const run = (...args) => execFileSync("pnpm", args, { cwd: host, stdio: "inherit" });
assert.equal(execFileSync("create-zudo-circuit-doc", ["--version"], { encoding: "utf8" }).trim(), "0.2.4");
execFileSync("create-zudo-circuit-doc", [host, "--yes", "--no-install", "--no-git",
  "--agent", "none", "--runtime-spec", "0.5.0", "--title", "PCB Gen field guide"],
  { stdio: "inherit" });
execFileSync("git", ["init", "--quiet"], { cwd: host });
assert.equal(execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim(), "11.5.2");
const record = readFileSync(new URL("dependencies.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const lock = record.match(/^```yaml\n([\s\S]+?\n)```$/m)?.[1];
assert.ok(lock, "Missing guide dependency record");
assert.equal(createHash("sha256").update(lock).digest("hex"),
  "8accf74d9c5666127b13136b722e804550705da6a2b56c508b09c30bf59e8bb8");
writeFileSync(join(host, "pnpm-lock.yaml"), lock, { flag: "wx" });
run("install", "--frozen-lockfile", "--strict-peer-dependencies");
run("circuit:check");

// Write only project-owned narrative pages in this new scaffold. Leave
// generated component records, selection and asset policy to circuit-doc.
const pages = {
  "project/index": "start",
  "project/how-we-work": "author",
  "project/next-actions": "troubleshoot",
  "architecture/index": "formats",
  "architecture/overview": "pipeline",
  "research/index": "inspect",
  "decisions/index": "scope",
  "verification/index": "verification",
};
const headings = new Map();
for (const [route, file] of Object.entries(pages)) {
  const source = readFileSync(new URL(file + ".md", import.meta.url), "utf8");
  const [heading, ...body] = source.trim().split("\n");
  assert.match(heading, /^# /);
  headings.set(route, heading.slice(2));
  const page = join(host, "doc/src/content/docs", route + ".mdx");
  const position = readFileSync(page, "utf8").match(/^sidebar_position: \d+$/m)[0];
  const output = ["---", "title: " + JSON.stringify(heading.slice(2)), position, "---", ...body];
  if (file === "verification") {
    output.push("", "## Current synthetic run", "", "| Project | Net | Pads | Pad groups |",
      "| --- | --- | --- | --- |", ...rows.map(row => "| " + row.join(" | ") + " |"),
      "", "Removing the first via from R1.2 toward TP3.1 split the pads into two groups. Restoring it recovered the original path.");
  }
  writeFileSync(page, output.join("\n") + "\n");
}
run("build");
run("check:site");
const dist = join(host, "doc/dist");
for (const [route, title] of headings) {
  const folder = route.replace(/\/index$/, "");
  const html = readFileSync(join(dist, "docs", folder, "index.html"), "utf8");
  assert.equal(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1], title, route);
  if (route === "verification/index") {
    const cells = [...html.matchAll(/<td>([^<]+)<\/td>/g)].map(match => match[1]);
    assert.deepEqual(cells, rows.flat().map(String));
  }
}
console.log("Local output", dist);
