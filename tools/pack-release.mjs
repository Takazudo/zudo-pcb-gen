// Explicit public candidates. No publish action, Git changes or root manifest changes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { cli, initializer } from "./pack-project.mjs";
import { packViewer } from "./pack-viewer.mjs";

export const version = "0.1.0";
const repository = "git+https://github.com/Takazudo/zudo-pcb-gen.git";
const digest = (bytes, alg = "sha256", encoding = "hex") => createHash(alg).update(bytes).digest(encoding);
const read = path => readFileSync(path, "utf8");
// Keep this independent of staging and npm's implicit inclusions. Review
// every change to the reachable modules and notices before updating it.
const allowed = {
  viewer: [
    "LICENSE.zfb.txt", "README.md", "assets.json", "index.html", "mount.d.ts",
    "mount.js", "offline.html", "package.json", "stage.d.ts", "stage.mjs", "viewer.css",
  ],
  cli: [
    "README.md", "package.json",
    "board-generator/index.js", "board-generator/layout.js", "board-generator/render.js",
    "circuit/index.js", "circuit/schema.js",
    "cli/build.mjs", "cli/dev.mjs", "cli/main.mjs", "cli/project.mjs",
    "compiler/footprints.js", "compiler/index.js",
    "connectivity/geometry.js", "connectivity/index.js", "connectivity/spatial.js",
    "contracts/index.js", "contracts/units.js",
    "kicad/board.js", "kicad/index.js", "kicad/model.js", "kicad/project.js",
    "kicad/reports.js", "kicad/sexpr.js",
    "project/assembly.js", "project/check.js", "project/compose.js", "project/identity.js",
    "project/index.js", "project/inspection.js", "project/notices.js", "project/physical.js",
    "project/portable.js", "project/read.js", "project/validate.js", "project/view.js",
    "scene/index.js", "scene/outline.js", "scene/silk.js",
    "board-generator/index.d.ts", "board-generator/layout.d.ts",
    "circuit/index.d.ts", "circuit/schema.d.ts", "compiler/index.d.ts",
    "connectivity/geometry.d.ts", "connectivity/index.d.ts", "contracts/index.d.ts", "contracts/units.d.ts",
    "kicad/board.d.ts", "kicad/index.d.ts", "kicad/model.d.ts", "kicad/project.d.ts",
    "kicad/reports.d.ts", "kicad/sexpr.d.ts",
    "project/assembly.d.ts", "project/check.d.ts", "project/compose.d.ts", "project/index.d.ts",
    "project/inspection-types.d.ts", "project/inspection.d.ts", "project/notices.d.ts",
    "project/physical.d.ts", "project/portable.d.ts", "project/read.d.ts", "project/validate.d.ts",
    "project/view.d.ts", "scene/index.d.ts", "scene/silk.d.ts", "schematic-layout/source.d.ts",
    "schematic-layout/index.js", "schematic-layout/source.js",
  ],
  create: [
    "README.md", "create.mjs", "divider.json", "package.json", "settings.mjs", "starter.md", "two-board.json",
  ],
};
const declarations = `export type View = "pcb" | "schematic" | "3d" | "checks" | "copper" | "parts" | "guides";
export interface Revision { project: string; epoch: number; sequence: number; manifest: string }
export type Options = ({ src: string; data?: never } | { data: object; src?: never }) & {
  board?: string;
  sheet?: string;
  view?: View;
  allowedViews?: View[];
  selected?: string;
  interaction?: Partial<Record<"pan" | "zoom" | "select" | "path", boolean>>;
  theme?: "auto" | "dark" | "light";
  height?: number | string;
  load?: "visible" | "manual" | "eager";
  expected?: Revision;
  fullscreen?: { href: string; revision: Revision };
  subscribe?: (notify: (revision: Revision) => void) => () => void;
};
export interface Inspector {
  update(data: unknown): Promise<void> | undefined;
  dispose(): void;
  load(): Promise<void>;
}
export function mount(root: HTMLElement, options: Options): Inspector;
export function boot(root: HTMLElement, reference: HTMLElement, subscribe?: Options["subscribe"]): Inspector;
`;

// Emit the public declarations from the same modules as the packaged JS.
// TypeScript needs a name for inferred branded keys across module boundaries.
// Expose the alias only to this declaration pass, leaving runtime code alone.
function cliTypes(cwd, write) {
  const rootDir = fileURLToPath(new URL("../packages/", import.meta.url));
  const options = {
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, types: [],
    declaration: true, emitDeclarationOnly: true, removeComments: true, allowImportingTsExtensions: true,
    rootDir, outDir: cwd,
  };
  const host = ts.createCompilerHost(options);
  const readSource = host.readFile;
  host.readFile = path => {
    const source = readSource(path);
    return path === join(rootDir, "contracts/index.ts") ? source.replace("type Key<", "export type Key<") : source;
  };
  const program = ts.createProgram(["kicad/index.ts", "project/index.ts"].map(file => join(rootDir, file)), options, host);
  const result = program.emit(undefined, (file, source) => {
    const name = relative(cwd, file);
    if (allowed.cli.includes(name)) write(name, source.replace(/"(\.{1,2}\/[\w/-]+)\.ts"/g, '"$1.js"'));
  });
  if (result.emitSkipped || result.diagnostics.length) throw Error("CLI declaration generation failed");
}

function prepare(key, cwd) {
  const path = name => join(cwd, name);
  const write = (name, contents) => writeFileSync(path(name), contents, { flag: "wx" });
  const metadata = JSON.parse(read(path("package.json")));
  assert.equal(metadata.private, true);
  assert.equal(metadata.version, "0.0.0");
  delete metadata.private;
  const { name } = metadata;
  let instructions;
  if (key === "viewer") {
    copyFileSync(new URL("../packages/pcb-stage/index.mjs", import.meta.url), path("stage.mjs"));
    write("mount.d.ts", declarations);
    write("stage.d.ts", 'import type { Options } from "./mount.js";\nexport function stagePage(options: Options & { subscribe?: never }): string;\n');
    metadata.exports["./mount"] = { types: "./mount.d.ts", import: "./mount.js" };
    metadata.exports["./stage"] = { types: "./stage.d.ts", import: "./stage.mjs" };
    instructions = `Use the browser ESM entry with the matching project build. Import
\`@takazudo/zudo-pcb-viewer/viewer.css\` in your bundler and call
\`mount(element, { src: "./view.json" })\` from
\`@takazudo/zudo-pcb-viewer/mount\`. Call dispose() on the returned
instance when removing the viewer. The stagePage helper in
\`@takazudo/zudo-pcb-viewer/stage\` generates iframe HTML for trusted
options alongside the build assets. Keep LICENSE.zfb.txt with those
assets. It contains the MIT notice for ZFB 10.2.1.`;
  } else if (key === "cli") {
    metadata.dependencies["@takazudo/zudo-pcb-viewer"] = version;
    cliTypes(cwd, write);
    metadata.exports = {
      "./kicad": { types: "./kicad/index.d.ts", import: "./kicad/index.js" },
      "./project": { types: "./project/index.d.ts", import: "./project/index.js" },
    };
    const build = path("cli/build.mjs");
    const generator = name + "@0.0.0";
    assert.equal(read(build).split(generator).length, 2);
    writeFileSync(build, read(build).replace(generator, name + "@" + version));
    instructions = `Inside a project with zpg.json run \`npx zpg validate\`,
\`npx zpg build\` and \`npx zpg dev\`. Stop the local server with Ctrl+C.
Keep the viewer notice in dist. Review the displayed data before sharing.
These tools perform no native verification or manufacturing checks.

Node ESM consumers can import \`importProject\` from
\`@takazudo/zudo-pcb-gen/kicad\` and \`inspectProject\` and \`readPortable\`
from \`@takazudo/zudo-pcb-gen/project\`.`;
  } else {
    const starter = path("starter.md");
    const text = read(starter);
    assert.ok(text.includes("## Editing the divider"));
    writeFileSync(starter, `# Inspect this project

Use Node 24.22.3 and npm 11. Run \`npm install\` and keep package-lock.json.
Use \`npm ci\` for repeat installs. Run \`npm run validate\`, \`npm run dev\`
or \`npm run build\`. Review the contents of dist before sharing.

` + text.slice(text.indexOf("## Editing the divider")));
    instructions = `Run \`npm create @takazudo/zudo-pcb-gen@${version} demo\` in a
directory where demo does not exist. Append \`-- --two-board\` for an
assembly. Inside the new project run \`npm install\`, \`npm run validate\`
and \`npm run build\`. The CLI and viewer are pinned together.`;
  }
  write("README.md", `# ${name} ${version}

${instructions}

Original project code and synthetic examples retain their existing rights.
No open source license is granted for those materials. Third-party notices
apply to the respective components.
`);
  const files = allowed[key].toSorted();
  const staged = readdirSync(cwd, { recursive: true, withFileTypes: true }).filter(f => !f.isDirectory()).map(f => {
    assert(f.isFile());
    return join(f.parentPath, f.name).slice(cwd.length + 1);
  }).sort();
  if (staged.length !== files.length || staged.some((file, i) => file !== files[i]))
    throw Error("Unreviewed or missing files in " + key + " candidate");
  Object.assign(metadata, {
    version, repository: { type: "git", url: repository }, license: "UNLICENSED",
    engines: { node: ">=24.12 <25", npm: ">=11 <12" },
    publishConfig: { access: "public", registry: "https://registry.npmjs.org/" },
    files: files.filter(file => file !== "package.json"),
  });
  writeFileSync(path("package.json"), JSON.stringify(metadata, null, 2) + "\n");
  return { metadata, files };
}

function pack(key, cwd, out) {
  const { metadata, files } = prepare(key, cwd);
  function run(...args) {
    const json = execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", out, ...args], { cwd });
    const [result] = JSON.parse(json);
    assert.equal(result.name, metadata.name);
    assert.equal(result.version, version);
    assert.deepEqual(result.files.map(f => f.path).sort(), files);
    return result;
  }
  const preview = run("--dry-run");
  const result = run();
  assert.deepEqual(result.files, preview.files);
  const archive = join(out, result.filename);
  const bytes = readFileSync(archive);
  assert.equal(result.integrity, "sha512-" + digest(bytes, "sha512", "base64"));
  assert.equal(result.size, bytes.length);
  const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trimEnd().split("\n");
  assert.deepEqual(entries.sort(), files.map(file => "package/" + file));
  const inventory = files.map(file => {
    const data = readFileSync(join(cwd, file));
    assert.ok(data.equals(execFileSync("tar", ["-xOzf", archive, "package/" + file], { maxBuffer: 16 * 1024 * 1024 })));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (/sourceMappingURL=|\x00|\/(?:workspace|Users|home|tmp)\/|["']file:(?:\.|\/)|BEGIN [\w ]*PRIVATE KEY/.test(text))
      throw Error("Unexpected content in " + file);
    return { file, bytes: data.length, sha256: digest(data) };
  });
  return { metadata, filename: result.filename, size: bytes.length, integrity: result.integrity, sha256: digest(bytes), inventory };
}

export function packRelease(destination) {
  assert(destination, "Supply a new destination for release candidates");
  const out = resolve(destination);
  mkdirSync(out);
  const scratch = mkdtempSync(join(tmpdir(), "zpg-candidate-"));
  try {
    return [["viewer", packViewer], ["cli", cli], ["create", initializer]].map(([key, stage]) => {
      const cwd = join(scratch, key);
      stage(cwd, "registry");
      return pack(key, cwd, out);
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(packRelease(process.argv[2]), null, 2));
