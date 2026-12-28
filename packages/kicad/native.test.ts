import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { runControls } from "../board-generator/verify-native.ts";
import type { diagnostics } from "./native.ts";

const labels = ["divider", "parallel", "incremental", "missing-via", "wrong-value"];
const cli = resolve("private-host", process.platform === "win32" ? "kicad-cli.exe" : "kicad-cli");
const resistor = "39fb4302-7ef2-8b4b-a9be-911ba62b5e24";
const track = "875f1d52-33ef-8310-8565-01932d661014";

function logic(index: number) {
  const parts = index === 1 ? [["R8", "47k", "R_Narrow"], ["C4", "100nF", "C_Narrow"]] :
    [["R1", index === 2 ? "33k" : "10k", "R_Wide"], ["R2", "10k", "R_Wide"],
      ["TP1", "IN", "TestPad"], ["TP2", "GND", "TestPad"], ["TP3", "OUT", "TestPad"]];
  const nets = index === 1 ? ["SIGNAL C4.1 R8.2", "RETURN C4.2 R8.1"] :
    ["IN TP1.1 R1.1", "OUT R1.2 R2.1 TP3.1", "GND R2.2 TP2.1"];
  return `(export (version E) (components ${parts.map(([ref, value, fp]) =>
    `(comp (ref ${ref}) (value ${value}) (footprint ZudoSynthetic:${fp}) (sheetpath (tstamps "/")))`).join("")})
    (nets ${nets.map(row => {
      const [name, ...nodes] = row.split(" ");
      return `(net (name /${name}) ${nodes.map(node => {
        const [ref, pin] = node.split(".");
        return `(node (ref ${ref}) (pin ${pin}))`;
      }).join("")})`;
    }).join("")}))`;
}

type Row = { label: string; result: string; trace: ReturnType<typeof diagnostics>; artifacts?: unknown[] };
type Options = { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; killSignal: string };

// Replace only execFile in this test process. Real project import, file IO,
// report readers, process error guard and control checks still run.
async function suite(t: TestContext, fault = "", target = 3, laterBuild?: string) {
  const controller = new AbortController();
  const dirs = new Set<string>();
  const records: object[] = [];
  const mock = t.mock.method(childProcess, "execFile", (file: string, args: string[], opts: Options,
    done: (error: object | null, stdout: string) => void) => {
    const { cwd, env } = opts;
    assert.equal(file, cli);
    assert.equal(opts.timeout, 180_000);
    assert.equal(opts.maxBuffer, 4_194_304);
    assert.equal(opts.killSignal, "SIGKILL");
    assert.equal(env.HOME, join(cwd, "profile"));
    const index = args.length === 1 ? dirs.size : dirs.size - 1;
    const build = index >= target && laterBuild ? laterBuild : "10.0.9+1";
    const version = build.split("+")[0]!;
    if (args.length === 1) {
      assert(!dirs.has(cwd));
      dirs.add(cwd);
      return done(null, version);
    }
    const inject = index === target ? fault : "";
    if (args[0] === "version") return done(null, inject === "build" ?
      "Version: 10.0.6, release build" : `Version: ${build}, release build`);
    if (args.includes("--help")) return done(null,
      "--severity-all --format --exit-code-violations --schematic-parity --exclude-drawing-sheet");
    const write = (name: string, body: string) => writeFileSync(join(cwd, name), body, { flag: "wx" });
    if (args[2] === "netlist") {
      write("logic.net", inject === "parts" ? logic(2) : logic(index));
      return done(null, "");
    }
    if (args[2] === "svg") {
      mkdirSync(join(cwd, "svg"));
      write("svg/sheet.svg", inject === "svg" ? "<svg " : "<svg ></svg>");
      return done(null, "");
    }
    const header = { $schema: "https://schemas.kicad.org/" + args[1] + ".v1.json",
      source: args.at(-1), kicad_version: version, coordinate_units: "mm",
      included_severities: ["error", "warning"], date: "2026-01-01T01:02:03", ignored_checks: [] };
    if (args[1] === "erc") {
      const uuid_path = index === 1 ? "/553d3329-ba11-83ff-9dbd-cb577b0cffd2" : "/8a9ecd5e-d478-805f-ab0f-061e523e050c";
      write("erc.json", JSON.stringify({ ...header, sheets: [{ uuid_path, path: "/", violations: [] }] }));
      if (inject === "stale") write("drc.json", "{}");
      return done(null, "");
    }
    assert(args.includes("--schematic-parity"));
    assert(!existsSync(join(cwd, "drc.json")));
    const cut = index === 3;
    const uuid = (inject === "object" ? !cut : cut) ? track : resistor;
    const finding = { type: cut ? "unconnected_items" : "footprint_symbol_mismatch", severity: "error",
      description: "Synthetic", excluded: inject === "excluded",
      items: [{ uuid, description: "Synthetic", pos: { x: 1, y: 2 } }] };
    const report = { ...header, violations: [] as object[], unconnected_items: [] as object[], schematic_parity: [] as object[] };
    if (index >= 3 || inject === "dirty") {
      report[inject === "section" ? "violations" : cut ? "unconnected_items" : "schematic_parity"].push(finding);
      if (inject === "excluded") report.violations.push({ ...finding, excluded: false, type: "other" });
    }
    if (inject !== "missing") write("drc.json", ["bad", "abort"].includes(inject) ? "{" : JSON.stringify(report));
    if (inject === "abort") return done({ signal: "SIGABRT", code: null }, "");
    if (inject === "killed") return done({ code: 5, killed: true }, "");
    if (inject === "timeout") return done({ signal: "SIGKILL", killed: true }, "");
    if (inject === "cancel") {
      controller.abort();
      return done({ code: "ABORT_ERR" }, "");
    }
    if (inject === "exit") return done({ code: 2 }, "");
    return done((index >= 3 || inject === "dirty") && inject !== "zero" ? { code: 5 } : null, "");
  });
  const code = await runControls(cli, controller.signal, record => records.push(record));
  mock.mock.restore();
  assert(!JSON.stringify(records).includes("private-host"));
  for (const dir of dirs) assert(!existsSync(dir));
  const summary = records.pop();
  const rows = records as Row[];
  assert.deepEqual(rows.map(r => r.label), labels.slice(0, fault === "cancel" ? target + 1 : 5));
  assert.equal(dirs.size, rows.length);
  if (laterBuild) {
    assert.equal(code, 1);
    assert.deepEqual(rows.map(r => r.result), Array(5).fill("passed"));
    assert.deepEqual(rows.map(r => r.trace.build), ["10.0.9+1", "10.0.9+1", "10.0.9+1", laterBuild, laterBuild]);
    assert.deepEqual(rows.map(r => r.trace.version), rows.map(r => r.trace.build!.split("+")[0]));
    assert.deepEqual(summary, { summary: "KiCad release or build drift", buildDrift: true,
      passed: 5, expected: 5, cancelled: false });
    return rows[target]!;
  }
  assert.equal(code, fault ? 1 : 0);
  assert.deepEqual(rows.map(r => r.result), rows.map((_, i) =>
    fault && i === target ? fault === "cancel" ? "cancelled" : "failed" : "passed"));
  assert.deepEqual(summary, { summary: fault ? "Incomplete native checks" : "All five native checks completed",
    expected: 5, passed: fault === "cancel" ? target : fault ? 4 : 5, cancelled: fault === "cancel" });
  return rows[target]!;
}

test("five isolated controls require full native evidence", async t => {
  const row = await suite(t);
  assert.equal(row.trace.build, "10.0.9+1");
  assert.equal(row.artifacts?.length, 4);
  assert.deepEqual(row.trace.reports, { erc: "validated", drc: "validated" });
  assert.equal(row.trace.commands.find(c => c.args[1] === "drc" && !c.args.includes("--help"))?.exit, 5);
});
for (const index of [3, 4]) {
  test(labels[index] + " SIGABRT leaves partial bytes untrusted", async t => {
    const row = await suite(t, "abort", index);
    assert.equal(row.trace.commands.at(-1)?.signal, "SIGABRT");
    assert.equal(row.trace.reports.drc, "unverified");
    assert.equal(row.artifacts, undefined);
  });
  for (const fault of ["section", "excluded", "object"]) {
    test(labels[index] + " rejects wrong " + fault, async t => { await suite(t, fault, index); });
  }
}
for (const fault of ["timeout", "killed", "bad", "missing", "exit", "zero", "cancel", "stale"]) {
  test("DRC " + fault, async t => {
    const row = await suite(t, fault);
    if (fault === "timeout") assert.equal(row.trace.commands.at(-1)?.failure, "timeout");
    if (fault === "missing") assert.equal(row.trace.reports.drc, "missing");
    if (fault === "exit") assert.equal(row.trace.commands.at(-1)?.exit, 2);
  });
}
for (const fault of ["build", "dirty", "parts", "svg"]) {
  test("clean divider rejects " + fault, async t => { await suite(t, fault, 0); });
}

for (const build of ["10.0.9+2", "10.0.6"]) {
  test("suite rejects drift from 10.0.9+1 to " + build + " despite five valid results", async t => {
    await suite(t, "", 3, build);
  });
}
