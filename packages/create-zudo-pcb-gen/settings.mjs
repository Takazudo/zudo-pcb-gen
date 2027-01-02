import { lstatSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export function settings([target, flag, packages, recipe, ...rest]) {
  if (!target || target.startsWith("-") || flag !== "--packages" || !packages ||
      (recipe && recipe !== "--two-board") || rest.length)
    throw Error("Usage: create-zudo-pcb-gen TARGET --packages TARBALL_DIRECTORY [--two-board]");
  const root = resolve(target);
  const devDependencies = {};
  for (const name of ["zudo-pcb-gen", "zudo-pcb-viewer"]) {
    const file = join(realpathSync(packages), "takazudo-" + name + "-0.0.0.tgz");
    if (!lstatSync(file).isFile()) throw Error("Expected local tarball");
    devDependencies["@takazudo/" + name] = "file:" + relative(root, file).split(sep).join("/");
  }
  return { root, devDependencies, recipe, install: "npm install --offline --ignore-scripts" };
}
