// Local private packages only. No workspaces, installs or generated metadata in source.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { circuitSchema, circuitSchemaV2 } from "../packages/circuit/schema.ts";
import { schemas } from "../packages/create-zudo-pcb-gen/schemas.mjs";
import { divider, twoBoard } from "../packages/project/examples.ts";
import { packViewer } from "./pack-viewer.mjs";

const source = fileURLToPath(new URL("../packages/", import.meta.url));
const metadata = { version: "0.0.0", private: true, type: "module", engines: { node: ">=24.12 <25" } };
const json = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });

export function initializer(dir, mode = "local") {
  mkdirSync(dir);
  json(join(dir, "package.json"), {
    ...metadata, name: "@takazudo/create-zudo-pcb-gen", bin: { "create-zudo-pcb-gen": "./create.mjs" },
  });
  for (const file of ["create.mjs", "starter.md"])
    copyFileSync(join(source, "create-zudo-pcb-gen", file), join(dir, file));
  copyFileSync(join(source, "create-zudo-pcb-gen", mode === "local" ? "settings.mjs" : "registry.mjs"),
    join(dir, "settings.mjs"));
  for (const [name, recipe] of [["divider", divider], ["two-board", twoBoard]]) {
    const { manifestBytes, resources } = recipe();
    const files = { "zpg.json": JSON.parse(Buffer.from(manifestBytes)) };
    for (const [path, bytes] of resources) files[path] = JSON.parse(Buffer.from(bytes));
    for (const [key, schema] of Object.entries({ ...schemas, circuit: { $schema: circuitSchema.$schema, oneOf: [circuitSchema, circuitSchemaV2] } }))
      files["schemas/" + key + ".schema.json"] = schema;
    json(join(dir, name + ".json"), files);
  }
}

export function cli(dir) {
  mkdirSync(dir);
  json(join(dir, "package.json"), {
    ...metadata, name: "@takazudo/zudo-pcb-gen", bin: { zpg: "./cli/main.mjs" },
    dependencies: { "@takazudo/zudo-pcb-viewer": metadata.version },
  });
  // Node doesn't strip TS under node_modules. Emit only reachable runtime
  // modules, without source maps, tests, fixture adapters or build tools.
  const seen = new Set();
  function emit(path) {
    const name = relative(source, path);
    if (seen.has(name)) return;
    if (!/^[\w-]+\/[\w-]+\.(ts|mjs)$/.test(name) || /test|example|native/.test(name))
      throw Error("Unexpected host source " + name);
    seen.add(name);
    const input = readFileSync(path, "utf8");
    const js = path.endsWith(".ts") ? ts.transpileModule(input, {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, removeComments: true },
    }).outputText : input;
    for (const { fileName } of ts.preProcessFile(js).importedFiles) {
      if (fileName.startsWith("node:") && name.startsWith("cli/")) continue;
      if (!fileName.startsWith(".")) throw Error("Unexpected dependency " + fileName);
      emit(resolve(dirname(path), fileName));
    }
    const output = join(dir, name.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, js.replace(/(from "\.{1,2}\/[^"]+)\.ts"/g, '$1.js"'), { flag: "wx" });
  }
  emit(join(source, "cli/main.mjs"));
}

export function packProject(destination) {
  const out = destination ? resolve(destination) : mkdtempSync(join(tmpdir(), "zpg-pack-"));
  if (destination) mkdirSync(out);
  const scratch = mkdtempSync(join(tmpdir(), "zpg-stage-"));
  try {
    for (const [key, stage] of [["viewer", packViewer], ["cli", cli], ["create", initializer]]) {
      const cwd = join(scratch, key);
      stage(cwd);
      execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--silent", "--pack-destination", out], { cwd });
    }
    return out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(packProject(process.argv[2]));
