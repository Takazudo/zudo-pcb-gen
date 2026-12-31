import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright-core";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packProject } from "./pack-project.mjs";
import { stageProject } from "./pack-viewer.mjs";
import { embedded } from "../packages/cli/build.mjs";
import { hash } from "../packages/cli/project.mjs";
import { readView } from "../packages/project/index.ts";
import { exercise } from "../packages/cli/browser.mjs";

const smoke = process.argv.includes("--smoke");
const scratch = mkdtempSync(join(tmpdir(), "zpg-consumer-"));
const demo = join(scratch, "demo"), pack = join(scratch, "tarballs");
const viewer = join(demo, "node_modules/@takazudo/zudo-pcb-viewer");
const path = name => join(demo, name);
const read = name => readFileSync(path(name), "utf8");
const json = name => JSON.parse(read(name));
const write = (name, data) => writeFileSync(path(name), typeof data === "string" ? data : JSON.stringify(data));
const cli = path("node_modules/.bin/zpg");
const create = join(scratch, "node_modules/.bin/create-zudo-pcb-gen");
const env = { ...process.env, npm_config_offline: "true", npm_config_cache: join(scratch, "cache") };
function run(cwd, bin, args, status = 0) {
  const result = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, status, [bin, ...args, result.stderr, result.stdout, result.error].join(" "));
  return result.stdout;
}
const init = (name, status = 0, ...extra) => run(scratch, create, [name, "--packages", pack, ...extra], status);
const validate = (status = 0, ...args) => JSON.parse(run(demo, cli, ["validate", "--json", ...args], status));
const build = (status = 0) => run(demo, cli, ["build"], status);
const circuit = "circuits/divider.json", layout = "boards/front/board.json";
const counts = report => Object.fromEntries(report.boards[0].nets.map(n => [n.name, n.count]));

function install() {
  packProject(pack);
  const names = readdirSync(pack).sort();
  assert.deepEqual(names, ["create-zudo-pcb-gen", "zudo-pcb-gen", "zudo-pcb-viewer"].map(n => "takazudo-" + n + "-0.0.0.tgz"));
  if (!smoke) {
    const repeat = packProject(join(scratch, "repeat"));
    for (const name of names) {
      const bytes = readFileSync(join(pack, name));
      assert.ok(bytes.equals(readFileSync(join(repeat, name))));
      console.log(name, hash(bytes));
    }
  }
  writeFileSync(join(scratch, "package.json"), '{"private":true}');
  run(scratch, "npm", ["install", "--offline", "--ignore-scripts", join(pack, names[0])]);
  function frozenInstall(dir) {
    const lock = join(dir, "package-lock.json");
    const before = hash(readFileSync(lock));
    run(dir, "npm", ["ci", "--offline", "--ignore-scripts"]);
    assert.equal(hash(readFileSync(lock)), before);
  }
  frozenInstall(scratch);
  init("demo");
  init("demo", 1);
  mkdirSync(join(scratch, "empty"));
  init("empty", 1);
  writeFileSync(join(scratch, "file"), "keep");
  init("file", 1);
  symlinkSync("empty", join(scratch, "alias"));
  init("alias", 1);
  init("alias/project", 1);
  assert.deepEqual(readdirSync(join(scratch, "empty")), []);
  assert.equal(readFileSync(join(scratch, "file"), "utf8"), "keep");
  init("stack", 0, "--two-board");
  run(demo, "npm", ["install", "--offline", "--ignore-scripts"]);
  frozenInstall(demo);
  for (const [dir, archives] of [[scratch, names.slice(0, 1)], [demo, names.slice(1)]]) {
    const bytes = readFileSync(join(dir, "package-lock.json"));
    const entries = Object.values(JSON.parse(bytes).packages).slice(1);
    assert.equal(entries.length, archives.length);
    for (const archive of archives) {
      const entry = entries.find(e => e.resolved?.startsWith("file:") && e.resolved.endsWith("/" + archive));
      const integrity = createHash("sha512").update(readFileSync(join(pack, archive))).digest("base64");
      assert.equal(entry?.integrity, "sha512-" + integrity);
    }
    console.log(dir === demo ? "demo lock" : "initializer lock", hash(bytes));
  }
  const before = readdirSync(demo, { recursive: true }).sort();
  const invalid = spawnSync(cli, ["unknown"], { cwd: demo, env, encoding: "utf8", timeout: 30000 });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr.trim(), "Usage: zpg validate [--json] [--strict] | dev [--port PORT] | build");
  assert.deepEqual(readdirSync(demo, { recursive: true }).sort(), before);
  const inventory = readdirSync(path("node_modules/@takazudo/zudo-pcb-gen"), { recursive: true });
  assert.ok(inventory.every(name => !/\.ts$|fixtures|\.test\.|examples|browser\.mjs/.test(name)));
  assert.equal(readdirSync(path("schemas")).length, 4);
  assert.equal(JSON.parse(run(demo, "npm", ["run", "--silent", "validate", "--", "--json"])).status, "valid");
}

// Interrupt the real installed entry point during synchronous staging. The
// preload only picks the instant of delivery. Signal dispatch and cleanup
// run in the CLI, without a production test switch or a timing race.
function interruptBuild(signal) {
  const hook = join(scratch, "interrupt.mjs");
  writeFileSync(hook, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { basename, dirname } from "node:path";
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      write(file, ...args);
      if (basename(file) === "assets.json" && basename(dirname(file)) === "next") {
        process.stderr.write("interrupting staged build\\n");
        process.kill(process.pid, ${JSON.stringify(signal)});
      }
    };
    syncBuiltinESMExports();
  `);
  const result = spawnSync(process.execPath, ["--import", hook, cli, "build"], {
    cwd: demo, env, encoding: "utf8", timeout: 30000,
  });
  assert.match(result.stderr, /interrupting staged build/);
  assert.equal(result.status, 1, signal + " " + result.stdout + result.stderr);
  assert.match(result.stderr, /aborted/i);
  assert.doesNotMatch(result.stdout, /Built dist/);
}

function partialProject() {
  const schema = json("schemas/circuit.schema.json");
  assert.deepEqual(schema.oneOf.map(s => s.properties.version.enum), [["1"], ["2"]]);
  assert.deepEqual(json("schemas/zpg.schema.json").properties.version.enum, [1, 2]);
  const original = read("zpg.json"), manifest = JSON.parse(original);
  const file = "circuits/draft.json";
  manifest.version = 2;
  manifest.circuits.push({ id: "logical", file });
  manifest.blocks.push({ id: "draft", circuit: "logical" });
  const complete = { ...json(circuit), version: "2", project: "logical" };
  const partial = structuredClone(complete);
  partial.components = partial.components.filter(p => p.id !== "input");
  const net = partial.nets.find(n => n.id === "supply");
  net.terminals = net.terminals.filter(t => t.component !== "input");
  write("zpg.json", manifest);
  write(file, partial);
  assert.equal(validate(1).diagnostics[0].code, "circuit.shape");
  net.status = "unresolved";
  write(file, partial);
  const report = validate();
  assert.equal(report.status, "incomplete");
  assert.deepEqual(validate(2, "--strict"), report);
  assert.deepEqual(report.diagnostics.find(d => d.category === "intent"), {
    category: "intent", code: "project.intent.unresolved", object: "net:_:draft:supply", severity: "warning", file,
  });
  assert.equal(report.references.length, 9);
  assert.equal(report.native, "not-run");
  assert.deepEqual(counts(report), { IN: 1, OUT: 1, GND: 1 });
  build();
  const view = readView(read("dist/view.json"));
  assert.equal(view.version, 2);
  assert.equal(view.inventory.length, 5);
  cpSync(path("dist"), join(scratch, "partial"), { recursive: true });
  write("zpg.json", original);
  build();
  console.log("PASS installed v2 normal, strict, invalid, build and unchanged v1 board");
  return { file, partial, complete, manifest, view };
}

// Intercept the installed static page in isolation. Only exact, versioned
// viewer requests can receive bytes. Never forward an unexpected URL.
async function viewerRequests(assets) {
  const useWebkit = process.env.VIEWER_WEBKIT === "1";
  const browser = await (useWebkit ? webkit : chromium).launch({
    executablePath: useWebkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN,
  });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const base = "http://127.0.0.1/site/";
    const allowed = new Map([[base, "index.html"]]);
    for (const name of ["mount.js", "viewer.css", "view.json"])
      allowed.set(base + name + "?v=" + assets[name].sha256, name);
    const seen = [];
    await page.route("**/*", route => {
      const request = route.request();
      const name = allowed.get(request.url());
      if (!name || request.method() !== "GET" || request.postDataBuffer() !== null) {
        seen.push("unexpected");
        return route.abort();
      }
      seen.push(name);
      return route.fulfill({ path: path("dist/" + name) });
    });
    await page.goto(base, { timeout: 10000 });
    await page.locator("svg").first().waitFor({ timeout: 6500 });
    assert.deepEqual(seen.sort(), [...allowed.values()].sort());
    console.log("PASS static GET", seen.join(", "));
  } finally {
    await browser.close();
  }
}

async function checks() {
  const original = [circuit, layout, "zpg.json"].map(read);
  const result = validate(0, "--strict");
  assert.equal(result.status, "valid");
  assert.deepEqual(result, validate());
  assert.deepEqual(result.inputs, [
    { source: "manifest", file: "zpg.json", hash: hash(original[2]) },
    { source: "circuit:divider", file: circuit, hash: hash(original[0]) },
    { source: "board:front", file: layout, hash: hash(original[1]) },
  ]);
  assert.equal(result.native, "not-run");
  assert.equal(result.boards[0].correspondence, "matched");
  assert.deepEqual(counts(result), { IN: 1, OUT: 1, GND: 1 });
  assert.equal(result.references.find(p => p.id === "stage:upper").ref, "R1");
  run(demo, "npm", ["run", "build"]);
  const baseline = read("dist/assets.json");
  const data = readView(read("dist/view.json"));
  const clean = () => assert.equal(read("dist/assets.json"), baseline);
  assert.deepEqual(data.revision, result.revision);
  const notice = readFileSync(join(viewer, "LICENSE.zfb.txt"), "utf8");
  const { assets } = JSON.parse(baseline);
  assert.deepEqual(readdirSync(path("dist")).sort(), [...Object.keys(assets), "assets.json"].sort());
  assert.deepEqual(Object.keys(assets).sort(),
    ["LICENSE.zfb.txt", "index.html", "mount.js", "offline.html", "view.json", "viewer.css"]);
  assert.deepEqual(JSON.parse(baseline), {
    version: 1, generator: "@takazudo/zudo-pcb-gen@0.0.0", revision: result.revision, assets,
  });
  for (const name of [...Object.keys(assets), "assets.json"]) {
    const payload = read("dist/" + name);
    assert.ok(!/kicad_(pcb|sch|pro|sym|mod|symbol_lib)|fp-lib-table|sym-lib-table|\.pretty\/|\b(receipt|outputHash|optionsHash|previousRevision)\b|boards\/front\/board\.json/i.test(payload),
      "unexpected private payload in " + name);
    assert.ok(original.every(source => !payload.includes(source)));
  }
  await viewerRequests(assets);
  for (const [key, record] of Object.entries(assets)) {
    const text = read("dist/" + key);
    assert.deepEqual(record, { bytes: Buffer.byteLength(text), sha256: hash(text) });
    assert.ok(!text.includes(scratch));
    assert.doesNotMatch(text, /127\.0\.0\.1|localhost|node:fs|\/events|zpg\.json|circuits\/divider|\.kicad_pcb|PRIVATE_SENTINEL/);
    if (key.endsWith(".html")) assert.ok(text.includes(notice));
  }
  const offline = read("dist/offline.html").match(/id="zpg-boot">([^<]+)<\/script>/);
  assert.deepEqual(JSON.parse(offline[1]), { data });
  assert.equal(embedded("</script></style>$&").includes("<"), false);
  assert.deepEqual([circuit, layout, "zpg.json"].map(read), original);
  stageProject(viewer, join(scratch, "reference"), data);
  write(".env", "PRIVATE_SENTINEL");
  build();
  clean();
  write(layout, "{");
  assert.equal(validate(1).diagnostics[0].file, layout);
  build(1);
  clean();
  write(layout, original[1]);
  const moved = json(layout);
  moved.placements.find(p => p.component === "upper").at[1] = "74";
  write(layout, moved);
  const wip = validate();
  assert.equal(wip.status, "incomplete");
  assert.deepEqual(counts(wip), { IN: 2, OUT: 2, GND: 1 });
  assert.deepEqual(validate(2, "--strict"), wip);
  assert.notEqual(result.revision.manifest, wip.revision.manifest);
  // The proposed revision differs from the installed one. Verify every
  // output byte, all author files and cleanup before retrying successfully.
  const output = () => readdirSync(path("dist")).sort().map(name => [name, hash(readFileSync(path("dist/" + name)))]);
  const prior = output();
  const sources = () => [circuit, layout, "zpg.json"].map(read);
  const proposed = sources();
  for (const signal of ["SIGTERM", "SIGINT"]) {
    interruptBuild(signal);
    assert.deepEqual(output(), prior);
    assert.deepEqual(sources(), proposed);
    assert.deepEqual(readdirSync(demo).filter(name => name.startsWith(".zpg-build-")), []);
    console.log("PASS", signal, "during staging, previous site and author bytes intact");
  }
  build();
  assert.deepEqual(json("dist/view.json").revision, wip.revision);
  const stale = read("dist/view.json");
  write(layout, original[1]);
  build();
  clean();
  if (!smoke) {
    const { build: commit } = await import(path("node_modules/@takazudo/zudo-pcb-gen/cli/build.mjs"));
    const { capture, openRoot } = await import(path("node_modules/@takazudo/zudo-pcb-gen/cli/project.mjs"));
    const root = openRoot(demo), input = capture(root);
    const controller = new AbortController();
    const pending = commit(root, input, data, controller.signal);
    controller.abort();
    await assert.rejects(pending, /aborted/i);
    const interrupted = commit(root, input, data, new AbortController().signal);
    write(circuit, original[0] + " ");
    await assert.rejects(interrupted, /changed/);
    clean();
    write(circuit, original[0]);
    write("dist/keep", "unowned");
    build(1);
    assert.equal(read("dist/keep"), "unowned");
    renameSync(path("dist/keep"), path("keep"));
    write("dist/assets.json", baseline + " ");
    build(1);
    assert.equal(read("dist/assets.json"), baseline + " ");
    write("dist/assets.json", baseline);
    write("dist/view.json", "unowned");
    build(1);
    assert.equal(read("dist/view.json"), "unowned");
    write("dist/view.json", JSON.stringify(data, null, 2) + "\n");
    renameSync(path("dist"), path("saved"));
    symlinkSync("saved", path("dist"));
    build(1);
    renameSync(path("dist"), path("link"));
    renameSync(path("saved"), path("dist"));
    renameSync(join(viewer, "mount.js"), path("module"));
    build(1);
    renameSync(path("module"), join(viewer, "mount.js"));
    clean();
    renameSync(path(circuit), path("original"));
    assert.equal(validate(1).diagnostics[0].code, "host.missing");
    symlinkSync("../../stack/" + circuit, path(circuit));
    assert.equal(validate(1).diagnostics[0].code, "host.unreadable");
    renameSync(path(circuit), path("linked"));
    write(circuit, " ".repeat(262145));
    assert.equal(validate(1).diagnostics[0].code, "host.size");
    renameSync(path("original"), path(circuit));
    renameSync(path("circuits"), path("real"));
    symlinkSync("../stack/circuits", path("circuits"));
    assert.equal(validate(1).diagnostics[0].code, "host.unreadable");
    renameSync(path("circuits"), path("linked-dir"));
    renameSync(path("real"), path("circuits"));
    const manifest = json("zpg.json");
    manifest.circuits[0].file = "../stack/" + circuit;
    write("zpg.json", manifest);
    assert.equal(validate(1).diagnostics[0].code, "project.manifest");
    write("zpg.json", original[2]);
    build();
    clean();
  }
  const logical = partialProject();
  clean();
  return { stale, data, moved, logical };
}

try {
  install();
  const fixtures = await checks();
  await exercise({ scratch, demo, cli, smoke, circuit, layout, read, write, ...fixtures });
  console.log("PASS local package consumer");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
