import assert from "node:assert/strict";
import test from "node:test";
import { digest, sourceId } from "../contracts/index.ts";
import { checkVersion, discover } from "./native.ts";
import { encode } from "./model.ts";
import { readReport } from "./reports.ts";

const uuid = "00e8356d-809a-44cd-be81-77b3bf7cb156";
const origin = { hash: digest("d".repeat(64)), source: sourceId("board"), format: "kicad_pcb", formatVersion: "20260206" };
const expected = { version: "10.0.9", file: "ports.kicad_pcb", kind: "drc" as const,
  status: 0, origin, sheets: new Map() };
const clean = {
  $schema: "https://schemas.kicad.org/drc.v1.json", kicad_version: expected.version, source: expected.file,
  coordinate_units: "mm", included_severities: ["error", "warning"], date: "2026-01-01T01:02:03",
  ignored_checks: [{ key: "demo", description: "Unused example" }],
  violations: [], unconnected_items: [], schematic_parity: [],
};
const finding = { type: "unconnected_items", description: "Disconnected points", severity: "error",
  items: [{ uuid, description: "Contact", pos: { x: 1, y: -2.5 } }] };
const report = (overrides = {}, status = 0) =>
  readReport(encode(JSON.stringify({ ...clean, ...overrides })), { ...expected, status });

test("v1 findings keep ignored rules, provenance, affected items and sections distinct", () => {
  assert.deepEqual(report().ignored, clean.ignored_checks);
  for (const section of ["violations", "unconnected_items", "schematic_parity"]) {
    const [issue] = report({ [section]: [finding] }, 5).findings;
    assert.equal(issue?.section, section);
    assert.equal(issue?.origin, origin);
    assert.equal(issue?.items[0]?.uuid, uuid);
    assert.equal(issue?.items[0]?.yMm, -2.5);
  }
});

test("no clean verdict from bad reports or mismatched process exits", () => {
  for (const item of [{ schematic_parity: null }, { source: "other" }, { kicad_version: "10.0.0" },
    { included_severities: ["error"] }, { $schema: "other" }, { ignored_checks: undefined },
    { coordinate_units: "in" }, { violations: [finding] }]) assert.throws(() => report(item));
  for (const status of [1, 5, 127, -1]) assert.throws(() => report({}, status));
  assert.throws(() => report({ unconnected_items: [{ ...finding, items: [{}] }] }, 5));
});

test("every authorized ERC sheet must occur exactly once", () => {
  const sheet = { ...origin, source: sourceId("child"), format: "kicad_sch" };
  const path = "/" + uuid;
  const expectedErc = { ...expected, kind: "erc" as const, file: "ports.kicad_sch", status: 5,
    sheets: new Map([[path, sheet]]) };
  const erc = (paths: string[]) => readReport(encode(JSON.stringify({
    ...clean, $schema: "https://schemas.kicad.org/erc.v1.json", source: expectedErc.file,
    sheets: paths.map(uuid_path => ({ uuid_path, path: "/", violations: [finding] })),
  })), expectedErc);
  assert.equal(erc([path]).findings[0]?.origin, sheet);
  assert.throws(() => erc([]));
  assert.throws(() => erc([path, path]));
  assert.throws(() => erc(["/unknown"]));
});

test("discovery ignores the working directory and rejects incompatible versions", async () => {
  assert.deepEqual(await discover([".", "bin"]), []);
  for (const value of ["9.0.2", "10.1.0", "10.0.1-nightly", "10.0.", "11.0.0"]) {
    assert.throws(() => checkVersion(value));
  }
  assert.equal(checkVersion("10.0.9"), "10.0.9");
});
