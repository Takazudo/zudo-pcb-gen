// Test registry installation without publishing or reaching the public registry.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { probePair } from "../packages/project/inspection-example.ts";
import { inspectProject } from "../packages/project/inspection.ts";
import { packRelease, version } from "./pack-release.mjs";

const exec = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "zpg-verify-release-"));
const path = name => join(scratch, name);
const registry = createServer();
const json = file => JSON.parse(readFileSync(file));
const viewer = "@takazudo/zudo-pcb-viewer", cli = "@takazudo/zudo-pcb-gen";

async function checkDev(cwd, env) {
  const child = spawn(join(cwd, "node_modules/.bin/zpg"), ["dev", "--port", "0"], { cwd, env });
  const exit = once(child, "exit");
  try {
    const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(30000) });
    const url = line.toString().trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const response = await fetch(url + "view.json", { signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).revision.manifest);
  } finally {
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
  }
}

async function verify() {
  const first = packRelease(path("packs"));
  assert.deepEqual(packRelease(path("repeat")), first);
  assert.deepEqual(first.map(row => row.metadata.name), [viewer, cli, "@takazudo/create-zudo-pcb-gen"]);
  assert.deepEqual(first.map(row => row.metadata.dependencies), [undefined, { [viewer]: version }, undefined]);
  const resources = new Map();
  registry.on("request", (req, res) => {
    const resource = resources.get(req.url.replace(/%2f/ig, "/"));
    if (req.method !== "GET" || !resource) return res.writeHead(404).end();
    res.setHeader("Content-Type", Buffer.isBuffer(resource) ? "application/octet-stream" : "application/json");
    res.end(resource);
  });
  registry.listen(0, "127.0.0.1");
  await once(registry, "listening");
  const base = "http://127.0.0.1:" + registry.address().port + "/";
  for (const { metadata, filename, integrity, size, sha256 } of first) {
    const bytes = readFileSync(path("packs/" + filename));
    assert.ok(bytes.equals(readFileSync(path("repeat/" + filename))));
    const { name } = metadata;
    const dist = { tarball: base + filename, integrity };
    resources.set("/" + filename, bytes);
    resources.set("/" + name, JSON.stringify({
      name, "dist-tags": { latest: version }, versions: { [version]: { ...metadata, dist } },
    }));
    console.log(filename, size, sha256, integrity);
  }
  const env = {
    PATH: process.env.PATH, HOME: scratch, npm_config_registry: base, npm_config_cache: path("cache"),
    npm_config_yes: "true", npm_config_audit: "false", npm_config_fund: "false", npm_config_fetch_retries: "0",
    npm_config_update_notifier: "false", npm_config_userconfig: path("empty.npmrc"),
  };
  writeFileSync(env.npm_config_userconfig, "@takazudo:registry=" + base + "\n");
  const options = cwd => ({ cwd, env, timeout: 90000 });
  const npm = (cwd, ...args) => exec("npm", args, options(cwd));
  for (const [tag, name, ...flags] of [["latest", "demo"], [version, "stack", "--", "--two-board"]]) {
    const cwd = path(name);
    await npm(scratch, "create", cli + "@" + tag, name, ...flags);
    const manifest = json(join(cwd, "package.json"));
    assert.deepEqual(manifest.devDependencies, { [cli]: version, [viewer]: version });
    assert.equal(json(join(cwd, "zpg.json")).boards.length, flags.length ? 2 : 1);
    await npm(cwd, "install");
    const lock = join(cwd, "package-lock.json");
    const before = readFileSync(lock);
    const { packages } = json(lock);
    assert.equal(Object.keys(packages).length, 3);
    for (const row of first.slice(0, 2)) {
      const entry = packages["node_modules/" + row.metadata.name];
      assert.equal(entry.version, version);
      assert.equal(entry.integrity, row.integrity);
      assert.equal(entry.resolved, base + row.filename);
    }
    await npm(cwd, "uninstall", "--no-save", cli, viewer);
    await assert.rejects(npm(cwd, "run", "validate"));
    await npm(cwd, "ci");
    assert.ok(before.equals(readFileSync(lock)));
    await npm(cwd, "run", "validate");
    const api = `import { mount, boot } from "@takazudo/zudo-pcb-viewer/mount";
import { stagePage } from "@takazudo/zudo-pcb-viewer/stage";
import { importProject } from "@takazudo/zudo-pcb-gen/kicad";
import { inspectProject, readPortable } from "@takazudo/zudo-pcb-gen/project";
if (![importProject, inspectProject, readPortable].every(f => typeof f === "function")) throw Error("Invalid project API");
if (typeof mount !== "function" || typeof boot !== "function" ||
    !stagePage({ src: "./view.json" }).includes("./mount.js")) throw Error("Invalid API");
`;
    writeFileSync(join(cwd, "api.ts"), api + `
import type { Files } from "@takazudo/zudo-pcb-gen/kicad";
import type { InspectionView } from "@takazudo/zudo-pcb-gen/project";
async function check(manifest: Uint8Array, resources: Files) {
  const inspection: InspectionView = await inspectProject(manifest, resources);
  const view = await readPortable(inspection);
  if (view.version === 3) {
    const result = await importProject(view.revision, "demo", resources, {
      libraryAliases: [{ uri: "local", target: "parts" }],
    });
    if (result.ok) result.snapshot.data.original("demo.kicad_pcb").byteLength;
    // @ts-expect-error A library binding needs a target.
    await importProject(view.revision, "demo", resources, {libraryAliases: [{uri:"local"}]});
  }
  // @ts-expect-error Inspection requires manifest bytes.
  await inspectProject("zpg.json", resources);
  // @ts-expect-error Portable data has a versioned shape.
  view.invalidProperty;
  mount(document.body, {src:"./view.json", expected:view.revision}).dispose();
}
// @ts-expect-error A stage also requires exactly one source.
stagePage({src:"./view.json", data:{}});
// @ts-expect-error Conflicting sources.
mount(document.body, {src:"./view.json", data:{}});
`);
    await exec(process.execPath, [fileURLToPath(import.meta.resolve("typescript/bin/tsc")),
      "--strict", "--noEmit", "--module", "NodeNext", "api.ts"], options(cwd));
    await exec(process.execPath, ["--input-type=module", "-e", api], options(cwd));
    console.log("PASS", name, "create, install, uninstall, ci, validate, types and ESM");
    await npm(cwd, "run", "build");
    assert.equal(json(join(cwd, "dist/assets.json")).generator, cli + "@" + version);
    await checkDev(cwd, env);
    if (name === "stack") {
      const {manifestBytes,resources} = await probePair();
      const expected = await inspectProject(manifestBytes,resources);
      for (const [file,bytes] of resources) {
        const dest = join(cwd,file);
        mkdirSync(dirname(dest),{recursive:true});
        writeFileSync(dest,bytes,{flag:"wx"});
      }
      writeFileSync(join(cwd,"zpg.json"),manifestBytes);
      const zpg = (...args) => exec(join(cwd,"node_modules/.bin/zpg"),args,options(cwd));
      const report = JSON.parse((await zpg("validate","--json")).stdout);
      assert.equal(report.status,"incomplete");
      assert.deepEqual(report.boards.map(b=>b.correspondence),["terminal-match","board-only"]);
      await assert.rejects(zpg("validate","--strict"),{code:2});
      await zpg("build");
      const data = join(cwd,"dist/view.json");
      assert.deepEqual(json(data),expected);
      await checkDev(cwd,env);
      const [file,bytes] = resources.entries().next().value;
      assert.ok(readFileSync(join(cwd,file)).equals(bytes));
      writeFileSync(join(cwd,file),"changed");
      await assert.rejects(zpg("build"),{code:1});
      assert.deepEqual(json(data),expected);
      console.log("PASS inspection conversion, strict status, watch server and stale source refusal");
    }
    await assert.rejects(npm(scratch, "create", cli + "@" + tag, name), /Target exists/);
    console.log("PASS", name, "build, dev, stop and existing target rejection");
  }
}
try {
  await verify();
} finally {
  registry.close();
  rmSync(scratch, { recursive: true, force: true });
}
