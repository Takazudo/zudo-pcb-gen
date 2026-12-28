import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { inspect } from "./native.ts";
const [cli, directory] = process.argv.slice(2);
if (!cli || !directory || process.argv.length !== 4) throw Error("Pass an authorized absolute kicad-cli path and a new directory");
await mkdir(directory);
for (const name of ["divider", "parallel"] as const) {
  const result = await inspect(cli, name, name === "divider" ? "economic" : "bare", join(directory, name));
  console.log(JSON.stringify({ name, ...result }));
}
console.log("Synthetic inspection complete. Approval blocked.");
