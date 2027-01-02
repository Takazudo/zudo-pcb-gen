#!/usr/bin/env node
import { build } from "./build.mjs";
import { serve } from "./dev.mjs";
import { assertCurrent, capture, inspect, openRoot } from "./project.mjs";

const controller = new AbortController();
for (const event of ["SIGINT", "SIGTERM"]) process.on(event, () => controller.abort());

async function main([command, ...args]) {
  const root = openRoot(process.cwd());
  if (command === "dev" && (!args.length ||
      (args.length === 2 && args[0] === "--port" && /^\d{1,5}$/.test(args[1]) && Number(args[1]) <= 65535)))
    return serve(root, Number(args[1] ?? 3000), controller.signal);
  if (!(command === "build" && !args.length) &&
      !(command === "validate" && args.every(a => ["--strict", "--json"].includes(a))))
    throw Error("Usage: zpg validate [--json] [--strict] | dev [--port PORT] | build");
  const input = capture(root);
  const { view, report } = await inspect(input, undefined, controller.signal);
  controller.signal.throwIfAborted();
  assertCurrent(root, input);
  if (command === "build" && view) {
    await build(root, input, view, controller.signal);
    console.log("Built dist · " + report.status + " · " + view.revision.manifest);
  } else if (args.includes("--json")) {
    console.log(JSON.stringify(report));
  } else {
    console.log(report.status + " · native checks not run");
    for (const d of report.diagnostics) console.log(d.file, d.code, d.object ?? d.message, ...(d.peer ? [d.peer] : []));
  }
  if (!view) process.exitCode = 1;
  else if (args.includes("--strict") && report.status === "incomplete") process.exitCode = 2;
}

main(process.argv.slice(2)).catch(error => {
  if (process.argv.includes("--json"))
    console.log(JSON.stringify({ status: "invalid", native: "not-run", diagnostics: [{ code: "host.changed", file: "zpg.json" }] }));
  else console.error(error.message);
  process.exitCode = 1;
});
