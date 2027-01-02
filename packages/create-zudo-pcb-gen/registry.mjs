import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function settings([target, recipe, ...rest]) {
  if (!target || target.startsWith("-") || (recipe !== undefined && recipe !== "--two-board") || rest.length)
    throw Error("Usage: create-zudo-pcb-gen TARGET [--two-board]");
  const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url)));
  return {
    root: resolve(target), recipe, install: "npm install",
    devDependencies: { "@takazudo/zudo-pcb-gen": version, "@takazudo/zudo-pcb-viewer": version },
  };
}
