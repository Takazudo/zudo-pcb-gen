import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve, dirname, basename, join, delimiter } from "node:path";
import { createHash } from "node:crypto";
import { divider, twoBoard } from "../packages/project/examples.ts";
import { compileProject, readProject, toView } from "../packages/project/index.ts";
import { stagePage } from "../packages/pcb-stage/index.mjs";
import { packViewer, stageProject } from "./pack-viewer.mjs";
import { verify } from "../packages/pcb-stage/browser.mjs";

const pin = "1a1fa15921cb7e6af1da392a58ef82775b356af1";
const [host, dest, bin] = process.argv.slice(2);
assert(host && dest && bin, "Expected Circuit Doc checkout, new scratch path and Node 26 + pnpm bin directory");
assert.equal(process.versions.node, "24.22.3");
const scratch = join(realpathSync(dirname(resolve(dest))), basename(resolve(dest)));
for (const tree of [host, join(import.meta.dirname, "..")])
  assert(!scratch.startsWith(realpathSync(tree) + "/"), "Scratch must be outside both checkouts");
const doc = join(scratch, "examples/minimal/doc");
const env = { ...process.env, PATH: resolve(bin) + delimiter + process.env.PATH };
const run = (cmd, args) => execFileSync(cmd, args, { cwd: scratch, env, stdio: "inherit" });
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
assert.equal(execFileSync("git", ["-C", host, "rev-parse", pin + "^{commit}"], {encoding:"utf8"}).trim(), pin);
mkdirSync(scratch);
const archive = join(scratch, "inputs.tar");
execFileSync("git", ["-C", host, "archive", "-o", archive, pin, "packages", "examples/minimal",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"]);
run("tar", ["-xf", archive]);
assert.equal(json(join(scratch, "packages/circuit-doc/package.json")).version, "0.7.1");
assert.equal(json(join(doc, "package.json")).dependencies["@takazudo/zfb"], "10.2.0");
const node = execFileSync("node", ["-v"], {env, encoding:"utf8"}).trim();
assert.match(node, /^v26\./);
assert(Number(node.split(".")[1]) >= 15);
assert.equal(execFileSync("pnpm", ["-v"], {env, cwd:scratch, encoding:"utf8"}).trim(), "11.5.2");
console.log({ pin, node, lock: digest(join(scratch, "pnpm-lock.yaml")) });
run("pnpm", ["install", "--frozen-lockfile"]);
run("pnpm", ["build"]);
const minimal = command => run("pnpm", ["--dir", "examples/minimal", command]);
minimal("circuit:check");

const pack = packViewer(join(scratch, "viewer"));
const assets = join(doc, "public/boards");
mkdirSync(assets);
for (const file of ["LICENSE.zfb.txt", "mount.js", "viewer.css"])
  copyFileSync(join(pack, file), join(assets, file));
async function compile({manifestBytes, resources}) {
  return toView(await compileProject(await readProject(manifestBytes, resources)));
}
const original = await compile(divider());
const stack = await compile(twoBoard());
const edited = divider();
const manifest = JSON.parse(new TextDecoder().decode(edited.manifestBytes));
manifest.sheets = [{id:"input", title:"Input channel control".repeat(2), parts:["stage:upper"]}];
edited.manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
const later = await compile(edited);
assert.notEqual(later.revision.manifest, original.revision.manifest);
const common = { board:"board:front", selected:"net:front:stage:middle", theme:"dark" };
stageProject(pack, join(assets, "full"), original, {...common, view:"pcb"});
console.log({ package:digest(join(pack,"package.json")), inventory:digest(join(pack,"assets.json")), ...json(join(pack,"assets.json")),
  fixture:digest(join(assets,"full/view.json")), revision:original.revision });
const source = { ...common, src:"./full/view.json", fullscreen:{href:"./full/", revision:original.revision} };
for (const [name, options] of Object.entries({
  diagram:{...source, view:"schematic", allowedViews:["schematic"], interaction:{zoom:false, pan:false, path:false}},
  board:{...source, view:"pcb", allowedViews:["pcb","copper","3d"], load:"manual", theme:"auto"},
  stack:{data:stack, board:"instance:panel", selected:"front:upper", view:"pcb", theme:"light"},
})) writeFileSync(join(assets, name + ".html"), stagePage(options));

// The exported inputs intentionally have no Git history.
const config = join(doc, "zfb.config.ts");
writeFileSync(config, read(config).replace("docHistory: true", "docHistory: false"));
const bindings = join(doc, "src/chrome-bindings.tsx");
writeFileSync(bindings, read(bindings).replace("...circuitDocMdxExtras", "...circuitDocMdxExtras, PcbStage") + `
function PcbStage({ name }: { name: string }) {
  if (!["diagram", "board", "stack"].includes(name)) throw Error("Unknown stage");
  return <iframe title={"Divider " + name} src={"/boards/" + name + ".html"}
    style={{ display:"block", border:"0", width:"100%", height:"clamp(36rem,75vh,48rem)" }} />;
}
`);
for (const [slug, body] of Object.entries({
  control:"",
  embedded:'<PcbStage name="diagram" />\n\n<PcbStage name="board" />',
  occurrences:'<PcbStage name="stack" />',
})) writeFileSync(join(doc, "src/content/docs/project", slug + ".mdx"),
  `---\ntitle: Divider\ndescription: Synthetic divider inspection\n---\n\nMiddle output (OUT)\n\n${body}\n`, {flag:"wx"});
minimal("circuit:check");
minimal("build");
for (const file of ["mount.js", "viewer.css", "LICENSE.zfb.txt", "full/view.json"]) {
  assert.equal(digest(join(doc,"dist/boards",file)), digest(join(assets,file)));
}
await verify(scratch, original.revision.manifest, later);
