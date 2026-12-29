#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

function create([target, flag, packages, recipe, ...rest]) {
  if (!target || target.startsWith("-") || flag !== "--packages" || !packages ||
      (recipe && recipe !== "--two-board") || rest.length)
    throw Error("Usage: create-zudo-pcb-gen TARGET --packages TARBALL_DIRECTORY [--two-board]");
  const root = resolve(target);
  if (realpathSync(dirname(root)) !== dirname(root)) throw Error("Use an existing real parent directory");
  const devDependencies = {};
  for (const name of ["zudo-pcb-gen", "zudo-pcb-viewer"]) {
    const file = join(realpathSync(packages), "takazudo-" + name + "-0.0.0.tgz");
    if (!lstatSync(file).isFile()) throw Error("Expected local tarball");
    devDependencies["@takazudo/" + name] = "file:" + relative(root, file).split(sep).join("/");
  }
  const starter = JSON.parse(readFileSync(new URL(recipe ? "two-board.json" : "divider.json", import.meta.url)));
  // Reserve the target itself first. Never merge into a directory, even an empty one.
  mkdirSync(root);
  function write(file, text) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    if (realpathSync(dirname(path)) !== dirname(path)) throw Error("Directory changed");
    writeFileSync(path, text, { flag: "wx" });
  }
  for (const [file, data] of Object.entries(starter)) write(file, JSON.stringify(data, null, 2) + "\n");
  write("package.json", JSON.stringify({
    private: true, type: "module", engines: { node: ">=24.12 <25" }, devDependencies,
    scripts: { dev: "zpg dev", validate: "zpg validate", build: "zpg build" },
  }, null, 2) + "\n");
  write(".gitignore", "node_modules/\ndist/\n.zpg-*/\n.env*\n*.tgz\n*.log\n");
  write("README.md", readFileSync(new URL("starter.md", import.meta.url)));
  console.log("Created project. Inside it run npm install --offline --ignore-scripts, then npm run dev.");
}

try { create(process.argv.slice(2)); }
catch (error) {
  console.error(error.code === "EEXIST" ? "Target exists. Choose a new directory." : error.message);
  process.exitCode = 1;
}
