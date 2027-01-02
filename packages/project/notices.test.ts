import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
// The CLI host is plain JavaScript without declarations.
// @ts-expect-error
import { capture, inspect, openRoot } from "../cli/project.mjs";
import { nm } from "../contracts/index.ts";
import { ProjectError } from "./check.ts";
import { cautions, changed, type Draft, type Input } from "./dogfood-examples.ts";
import { twoBoard } from "./examples.ts";
import { notices } from "./notices.ts";
import { compileProject, readProject, readView, toView, type View } from "./index.ts";

const compile = async ({ manifestBytes, resources }: Input) =>
  toView(await compileProject(await readProject(manifestBytes, resources)));
type Route = { id: string; net: string; y?: string; from?: string; to?: string; layer?: string };
// Short horizontal tracks in an empty corner, 0.2 mm wide.
const track = ({ id, net, y = "91", from = "104", to = "106", layer = "F.Cu" }: Route) =>
  ({ id, net, layer, start: [from, y], end: [to, y], width: "0.2" });
const via = (id: string, net: string, at: string[]) => ({ id, net, at, diameter: "1", drill: "0.5" });
const project = (notices: unknown, change: (d: Draft) => void = () => {}) =>
  compile(changed(d => { if (notices !== undefined) d.manifest.settings = { notices }; change(d); }));
const found = (view: View) => view.diagnostics.filter(d => d.category === "copper")
  .map(d => [d.code.slice("project.copper.".length), d.object, ...(d.peer ? [d.peer] : [])].join(" "));

test("each caution is reported with its copper and leaves the rest of the view alone", async () => {
  const expected = [
    "near board:front:segment:near board:front:segment:stub",
    "loose board:front:segment:loose",
    "via-in-pad board:front:via:inpad pad:front:stage:input:probe:1",
  ];
  for (const [i, { name, change }] of cautions.entries()) {
    const view = await compile(changed(change));
    assert.deepEqual(found(view), [expected[i]], name);
    assert.ok(view.diagnostics.every(d => d.category !== "copper" || d.severity === "warning"));
    assert.deepEqual(readView(JSON.stringify(view)), view);
    const silent = await compile(changed(d => { change(d); delete d.manifest.settings; }));
    assert.deepEqual(found(silent), []);
    assert.ok(!("notices" in silent));
    const { notices, revision, diagnostics, ...rest } = view;
    const { revision: _, diagnostics: before, ...plain } = silent;
    assert.deepEqual(rest, plain);
    assert.deepEqual(diagnostics.filter(d => d.category !== "copper"), before.map(d =>
      d.category === "freshness" ? diagnostics.find(x => x.category === "freshness") : d));
  }
});

test("spacing is exact, per layer and only between different nets", async () => {
  const pair = (gap: string, other: Partial<Route> = {}) => (d: Draft) => { d.layout.segments.push(
    track({ id: "a", net: "ground" }), track({ id: "b", net: "supply", y: gap, ...other })); };
  // Centres 0.5 mm apart leave 0.3 mm of space.
  for (const [spacing, near] of [["0.299999", 0], ["0.3", 0], ["0.300001", 1]] as const)
    assert.equal(found(await project({ spacing }, pair("91.5"))).length, near, spacing);
  const near = ["near board:front:segment:a board:front:segment:b"];
  assert.deepEqual(found(await project({ spacing: "0.4" }, pair("91.5"))), near);
  assert.deepEqual(found(await project({ spacing: "0.4" }, pair("91.5", { layer: "B.Cu" }))), []);
  assert.deepEqual(found(await project({ spacing: "0.4" }, pair("91.5", { net: "ground" }))), []);
  // Track ends are round. Offsets of 0.3 and 0.4 mm are 0.5 mm apart.
  const corner = pair("91.4", { from: "106.3", to: "108" });
  assert.deepEqual(found(await project({ spacing: "0.3" }, corner)), []);
  assert.deepEqual(found(await project({ spacing: "0.300001" }, corner)), near);
});

test("a via is near copper on both layers, and a pad only on the front", async () => {
  for (const layer of ["F.Cu", "B.Cu"]) assert.deepEqual(found(await project({ spacing: "0.3" }, d => {
    d.layout.vias.push(via("v", "supply", ["105", "91"]));
    d.layout.segments.push(track({ id: "t", net: "ground", y: "91.8", layer }));
  })), ["near board:front:segment:t board:front:via:v"], layer);
  for (const [layer, count] of [["F.Cu", 1], ["B.Cu", 0]] as const) {
    const view = await project({ spacing: "0.3" }, d => d.layout.segments.push(
      // The pad of `input` is a circle around 107, 71.
      track({ id: "t", net: "ground", y: "72", from: "106", to: "108", layer })));
    assert.equal(found(view).length, count, layer);
  }
});

test("copper counts as loose only when its whole island has no pad", async () => {
  const wanted = { looseCopper: true };
  const island = (d: Draft) => { d.layout.segments.push(track({ id: "b", net: "ground" }),
    track({ id: "a", net: "ground", from: "106", to: "108", layer: "B.Cu" }));
    d.layout.vias.push(via("v", "ground", ["106", "91"])); };
  assert.deepEqual(found(await project(wanted)), []);
  assert.deepEqual(found(await project(wanted, island)), ["loose board:front:segment:a"], "one notice per island");
  assert.deepEqual(found(await project(wanted, d => { island(d); d.layout.segments.push(
    track({ id: "far", net: "ground", y: "94" })); })),
  ["loose board:front:segment:a", "loose board:front:segment:far"]);
  // A lone via, and a spur that hangs on a pad.
  assert.deepEqual(found(await project(wanted, d => d.layout.vias.push(via("v", "ground", ["106", "91"])))),
    ["loose board:front:via:v"]);
  assert.deepEqual(found(await project(wanted, d => d.layout.segments.push(
    track({ id: "spur", net: "supply", y: "71", from: "104", to: "107" })))), []);
});

test("a via is in a pad when its hole touches the pad", async () => {
  const pad = (await project(undefined)).boards[0]!.copper.find(c => c.id === "pad:front:stage:input:probe:1")!;
  assert.ok(pad.kind === "pad" && pad.shape === "circle");
  const reach = pad.width / 2 + 250_000;
  for (const [x, count] of [[0, 1], [reach, 1], [reach + 1, 0]] as const) {
    const at = [((107_000_000 - x) / 1e6).toFixed(6), "71"];
    const view = await project({ viaInPad: true }, d => d.layout.vias.push(via("v", "supply", at)));
    assert.deepEqual(found(view), count ? ["via-in-pad board:front:via:v " + pad.id] : [], String(x));
  }
});

test("notices are deterministic, bounded and apply to every board", async () => {
  const all = { spacing: "5", looseCopper: true, viaInPad: true };
  const extra = [track({ id: "x", net: "ground" }), track({ id: "y", net: "supply", y: "91.5" })];
  const one = await project(all, d => { d.layout.segments.push(...extra); });
  const two = await project(all, d => { d.layout.segments.push(...extra); d.layout.segments.reverse(); });
  assert.ok(found(one).length > 3);
  assert.deepEqual(found(one), found(two));

  const crowd = (rows: number) => (d: Draft) => { for (let i = 0; i < rows; i++) for (const [net, from, to] of
    [["ground", "102", "103"], ["supply", "104", "105"]] as const)
    d.layout.segments.push(track({ id: net + i, net, from, to, y: String(80 + i * 0.5) })); };
  // Exactly 256 pairs leave nothing out.
  const board = (await project(undefined, crowd(16))).boards[0]!;
  const tracks = { ...board, copper: board.copper.filter(c => /:(ground|supply)\d+$/.test(c.id)) };
  const exact = notices(tracks, board.graph, { spacing: nm(20_000_000) });
  assert.equal(exact.length, 256);
  assert.ok(exact.every(n => n.state === "near"));
  const limit = found(await project({ spacing: "10" }, crowd(17)));
  assert.equal(limit.filter(n => n.startsWith("near ")).length, 256);
  assert.deepEqual(limit.filter(n => !n.startsWith("near ")), ["more-near board:front"]);

  const { manifestBytes, resources } = twoBoard();
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  manifest.settings = { notices: { spacing: "5" } };
  const boards = found(await compile({ manifestBytes: new TextEncoder().encode(JSON.stringify(manifest)), resources }));
  for (const id of ["front", "core"]) assert.ok(boards.some(n => n.startsWith("near board:" + id + ":")), id);
  assert.ok(boards.every(n => n.includes(":front:") !== n.includes(":core:")), "boards are never compared");
});

test("a setting that asks for nothing or is unclear is refused", async () => {
  for (const [notices, path] of [[{}, "$.settings.notices"], [null, "$.settings.notices"], [[], "$.settings.notices"],
    [{ clearance: "0.2" }, "$.settings.notices"], [{ looseCopper: false }, "looseCopper"], [{ viaInPad: 1 }, "viaInPad"],
    ...[0.2, 1, "", "0", "-0.2", "10.000001", "0.2mm", "1e-1", "0.0000001", null].map(spacing => [{ spacing }, "spacing"] as const),
  ] as [unknown, string][]) {
    await assert.rejects(project(notices), (e: ProjectError) => e instanceof ProjectError && e.message.includes(path),
      JSON.stringify(notices));
  }
  await assert.rejects(project({ spacing: 0.2 }), /spacing — Expected a decimal mm string, received number 0\.2/);
  await assert.rejects(compile(changed(d => { d.manifest.settings = {}; })), /\$\.settings — Expected models or notices/);
  assert.deepEqual((await project({ spacing: "10" })).notices, { spacing: 10_000_000 });
});

test("existing refusals stay errors with every notice switched on", async () => {
  const all = { spacing: "0.1", looseCopper: true, viaInPad: true };
  const message = (e: ProjectError) => e instanceof ProjectError && !/notice|spacing/.test(e.message);
  const refused: ((d: Draft) => void)[] = [
    d => d.layout.segments.push(track({ id: "short", net: "ground", y: "71", from: "107", to: "109" })),
    d => d.layout.segments.push(track({ id: "out", net: "ground", from: "100", to: "102" })),
    d => d.layout.vias.push(via("v", "ground", ["107", "71"])),
  ];
  for (const change of refused) {
    const reason = await project(undefined, change).then(() => "", (e: ProjectError) => e.message);
    await assert.rejects(project(all, change), (e: ProjectError) => message(e) && e.message === reason);
  }
  const open = await project(all, d => { d.layout.vias = d.layout.vias.filter(v => v.id !== "up"); });
  assert.ok(open.diagnostics.some(d => d.category === "continuity" && d.severity === "error"));
  assert.deepEqual(found(open), [], "copper that reaches a pad is not loose");
});

test("a view with notices that disagree with its request is refused", async () => {
  const view = await compile(changed(cautions[0]!.change));
  const forge = (change: (v: any) => void) => {
    const copy = JSON.parse(JSON.stringify(view));
    change(copy);
    return () => readView(JSON.stringify(copy));
  };
  assert.doesNotThrow(forge(() => {}));
  for (const change of [
    (v: any) => { v.diagnostics = v.diagnostics.filter((d: any) => d.category !== "copper"); },
    (v: any) => { delete v.diagnostics.find((d: any) => d.peer).peer; },
    (v: any) => { delete v.notices; }, (v: any) => { v.notices.spacing = 1000; },
    (v: any) => { v.notices.spacing = "0.1"; }, (v: any) => { v.notices = {}; },
  ]) assert.throws(forge(change), ProjectError);
  // Nothing was found here, so only the request itself can be wrong.
  const quiet = await project({ spacing: "0.1" });
  for (const notices of [null, {}, { spacing: null }, { spacing: "0.1" }, { spacing: 0 }, { spacing: -1 },
    { spacing: 10_000_001 }, { looseCopper: false }, { clearance: 1 }])
    assert.throws(() => readView({ ...quiet, notices }), /\$\.notices/, JSON.stringify(notices));
});

test("the CLI names the board file and keeps the project valid", async (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "notices-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const { manifestBytes, resources } = changed(cautions[0]!.change);
  for (const [file, bytes] of [["zpg.json", manifestBytes] as const, ...resources]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), bytes);
  }
  const { report } = await inspect(capture(openRoot(dir)));
  assert.equal(report.status, "valid");
  assert.deepEqual(report.diagnostics.filter((d: { category: string }) => d.category === "copper"), [{
    category: "copper", code: "project.copper.near", severity: "warning", file: "boards/front/board.json",
    object: "board:front:segment:near", peer: "board:front:segment:stub" }]);
  const numeric = JSON.parse(new TextDecoder().decode(manifestBytes));
  numeric.settings.notices.spacing = 0.2;
  const other = mkdtempSync(join(tmpdir(), "notices-"));
  t.after(() => rmSync(other, { recursive: true }));
  writeFileSync(join(other, "zpg.json"), JSON.stringify(numeric));
  const refused = (await inspect(capture(openRoot(other)))).report;
  assert.equal(refused.status, "invalid");
  assert.equal(refused.diagnostics[0].message, "$.settings.notices.spacing — Expected a decimal mm string, received number 0.2");
  const main = fileURLToPath(new URL("../cli/main.mjs", import.meta.url));
  const text = execFileSync(process.execPath, [main, "validate", "--strict"], { cwd: dir, encoding: "utf8" });
  assert.ok(text.includes("boards/front/board.json project.copper.near board:front:segment:near board:front:segment:stub\n"), text);
});
