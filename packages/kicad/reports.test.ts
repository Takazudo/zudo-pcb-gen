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
const header = {
  $schema: "https://schemas.kicad.org/drc.v1.json", kicad_version: expected.version, source: expected.file,
  coordinate_units: "mm", included_severities: ["error", "warning"], date: "2026-01-01T01:02:03",
  ignored_checks: [{ key: "demo", description: "Unused example" }],
};
const clean = {
  ...header, violations: [], unconnected_items: [], schematic_parity: [],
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
    ...header, $schema: "https://schemas.kicad.org/erc.v1.json", source: expectedErc.file,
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

for (const kind of ["erc", "drc"] as const) {
  const file = kind === "erc" ? "ports.kicad_sch" : "ports.kicad_pcb";
  const path = "/" + uuid;
  const parse = (overrides: object, status = 0) => readReport(encode(JSON.stringify({
    ...header, source: file, $schema: "https://schemas.kicad.org/" + kind + ".v1.json",
    ...(kind === "erc" ? { sheets: [{ uuid_path: path, path: "/", violations: [] }] } : clean),
    ...overrides,
  })), { ...expected, kind, file, status, sheets: new Map([[path, origin]]) });
  test(kind + " rejects unknown severity even alongside error and warning", () => {
    assert.throws(() => parse({ included_severities: ["error", "warning", "unexpected"] }));
    assert.deepEqual(parse({ included_severities: ["warning", "error", "exclusion"] }).findings, []);
  });
  test(kind + " rejects unknown fields and mixed report sections", () => {
    assert.throws(() => parse({ unexpected: [] }));
    assert.throws(() => parse(kind === "erc" ? { violations: [] } : { sheets: [] }));
  });
  test(kind + " validates calendar dates, wall time and optional offsets", () => {
    for (const date of ["not a date", "2025-02-29T01:02:03", "2026-04-31T22:00:00", "2026-01-01T24:00:00",
      "2026-01-01T00:00:60", "2026-01-01T00:00:00+05:60", "2026-01-01", "2026-01-01T10:00:00Z!"]) {
      assert.throws(() => parse({ date }), date);
    }
    for (const date of ["2024-02-29T23:59:59", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00.123+09:00"]) {
      assert.equal(parse({ date }).date, date);
    }
  });
  test(kind + " checks the v1 nested objects before accepting findings", () => {
    function violations(entry: object) {
      const violations = [{ ...finding, ...entry }];
      return parse(kind === "erc" ? { sheets: [{ uuid_path: path, path: "/", violations }] } : { violations }, 5);
    }
    assert.throws(() => violations({ unknown: 1 }));
    assert.throws(() => violations({ items: [{ ...finding.items[0], extra: 2 }] }));
    assert.throws(() => violations({ items: [{ ...finding.items[0], pos: { x: 1, y: 2, z: 3 } }] }));
    if (kind === "erc") {
      assert.throws(() => violations({ layer: "F.Cu" }));
      assert.throws(() => parse({ sheets: [{ uuid_path: path, path: "/", violations: [], other: 1 }] }));
    } else {
      for (const bad of [{ comment: false }, { layer: 2 }, { pos: { x: 1 } }]) assert.throws(() => violations(bad));
      const [detail] = violations({ comment: "", layer: "F.Cu", pos: { x: 0, y: 1 } }).findings;
      assert.equal(detail?.comment, "");
      assert.equal(detail?.layer, "F.Cu");
      assert.deepEqual(detail?.position, { xMm: 0, yMm: 1 });
    }
    assert.equal(violations({ severity: "warning" }).findings.length, 1);
  });
}
