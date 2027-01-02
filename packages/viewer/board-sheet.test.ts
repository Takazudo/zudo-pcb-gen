import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test, { type TestContext } from "node:test";
import { chromium, webkit, type Browser } from "playwright-core";
import { encode } from "../project/check.ts";
import { separateBoards, type Input } from "../project/dogfood-examples.ts";
import { twoBoard } from "../project/examples.ts";
import { compileProject, readProject, toView, type View } from "../project/index.ts";
import type { Options } from "./mount.ts";

const origin = "http://127.0.0.1";
const compile = async ({ manifestBytes, resources }: Input) =>
  toView(await compileProject(await readProject(manifestBytes, resources)));
const revise = (input: Input, change: (manifest: any, read: (file: string) => any) => void): Input => {
  const text = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
  const manifest = text(input.manifestBytes), resources = new Map(input.resources);
  change(manifest, file => {
    const value = text(resources.get(file)!);
    return { value, save: () => resources.set(file, encode(value)) };
  });
  return { manifestBytes: encode(manifest), resources };
};

// Serve the sources directly, so this stays independent of the staged build.
async function open(t: TestContext, browser: Browser, data: View, options: Options) {
  const page = await browser.newPage({ locale: "en-US" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><link rel="stylesheet" href="/packages/viewer/viewer.css"><div id="root"></div>' });
    if (path === "/packages/viewer/viewer.css") return route.fulfill({ path: "." + path });
    if (/^\/(packages|apps)\/[\w/-]+\.ts$/.test(path)) return route.fulfill({ contentType: "text/javascript",
      body: stripTypeScriptTypes(readFileSync("." + path, "utf8")) });
    return route.abort();
  });
  await page.goto(origin + "/");
  await page.evaluate(async ({ data, options }) => {
    const { mount } = await import("/packages/viewer/mount.ts" as string);
    Object.assign(window, { viewer: mount(document.getElementById("root"), { data, ...options }) });
  }, { data, options });
  const host = page.locator(".zpg-viewer");
  const board = host.getByLabel("Board", { exact: true }), sheet = host.getByLabel("Sheet", { exact: true });
  return {
    page, host, board, sheet,
    show: (view: string) => host.locator(`nav [data-view="${view}"]`).click(),
    parts: () => host.locator(".zpg-stage [data-object]").evaluateAll(b => b.map(x => (x as HTMLElement).dataset.object!)),
    drawn: () => host.locator(".zpg-stage [data-symbol]").evaluateAll(b => [...new Set(b.map(x => (x as SVGElement).dataset.symbol!))]),
    update: (data: View) => page.evaluate(data => (window as any).viewer.update(data), data),
  };
}

test("choosing a board opens its sheet and lists its parts first", { timeout: 60000 }, async t => {
  const engine = process.env.VIEWER_WEBKIT === "1" ? webkit : chromium;
  const executablePath = engine === webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
  const browser = await engine.launch(executablePath ? { executablePath } : {});
  t.after(() => browser.close());
  const separate = await compile(separateBoards());
  const schematic = { view: "schematic" } as const;

  await t.test("the initial board opens its sheet unless a sheet or selection is given", async t => {
    for (const [options, expected] of [
      [{ board: "board:own" }, "own"],
      [{ board: "own" }, "own"],
      [{ board: "board:own", sheet: "own" }, "own"],
      [{ board: "board:own", sheet: "out" }, "out"],
      [{ board: "board:own", selected: "own:upper" }, "own"],
      [{ board: "board:own", selected: "out:upper" }, "own"],
    ] as const) {
      const v = await open(t, browser, separate, { ...schematic, ...options });
      assert.equal(await v.sheet.inputValue(), expected, JSON.stringify(options));
      assert.equal(await v.host.getAttribute("data-scope"), "board:own");
    }
    const none = await open(t, browser, separate, schematic);
    assert.equal(await none.sheet.inputValue(), "in", "no board opens the first sheet");

    // `own` has two sheets and the circuit `out` has no board.
    const partial = await compile(revise(separateBoards(), m => {
      const [first, out] = m.sheets;
      m.sheets = [first, out, { id: "one", parts: ["own:upper"] }, { id: "two", parts: ["own:tap"] }];
      delete m.blocks[1].board;
      m.boards = m.boards.filter((b: { id: string }) => b.id !== "out");
    }));
    for (const [options, scope, sheet] of [
      [{ board: "board:own", selected: "own:tap" }, "board:own", "two"],
      [{ selected: "own:tap" }, "board:own", "two"],
      [{ selected: "out:upper" }, "", "out"],
      [{ board: "board:own", selected: "out:upper" }, "board:own", "one"],
    ] as const) {
      const v = await open(t, browser, partial, { ...schematic, ...options });
      assert.equal(await v.host.getAttribute("data-scope"), scope, JSON.stringify(options));
      assert.equal(await v.sheet.inputValue(), sheet, JSON.stringify(options));
    }
  });

  await t.test("a board change follows, and a manual sheet, Back and updates hold", async t => {
    const v = await open(t, browser, separate, { ...schematic, board: "board:own", sheet: "own" });
    await v.board.selectOption("board:out");
    assert.equal(await v.sheet.inputValue(), "out");
    assert.ok((await v.drawn()).every(id => id.startsWith("out:")));
    await v.sheet.selectOption("in");
    assert.equal(await v.sheet.inputValue(), "in");
    assert.equal(await v.host.getAttribute("data-scope"), "board:out");
    await v.update(await compile(revise(separateBoards(), m => { m.sheets[0].title = "Renamed"; })));
    assert.equal(await v.sheet.inputValue(), "in");
    assert.equal(await v.host.getAttribute("data-scope"), "board:out");
    const back = v.host.getByRole("button", { name: "Back" });
    for (const [sheet, board] of [["out", "board:out"], ["own", "board:own"]]) {
      await back.click();
      assert.equal(await v.sheet.inputValue(), sheet);
      assert.equal(await v.board.inputValue(), board);
    }
    await v.board.selectOption("");
    assert.equal(await v.sheet.inputValue(), "own", "no board keeps the sheet");
  });

  await t.test("the board list follows the project file", async t => {
    for (const ids of [["in", "out", "hit", "own"], ["own", "hit", "out", "in"]]) {
      const v = await open(t, browser, await compile(separateBoards(ids)), schematic);
      assert.deepEqual(await v.board.locator("option").evaluateAll(o =>
        o.map(x => (x as HTMLOptionElement).value).filter(Boolean)), ids.map(id => "board:" + id));
    }
  });

  await t.test("the keyboard focus stays on the board list", async t => {
    const v = await open(t, browser, separate, { ...schematic, board: "board:in" });
    await v.board.focus();
    await v.board.selectOption("board:own");
    assert.ok(await v.board.evaluate(e => e === document.activeElement));
  });

  await t.test("an unknown board needs an explicit choice", async t => {
    const v = await open(t, browser, separate, { ...schematic, board: "board:none", sheet: "out" });
    assert.match(await v.host.locator("footer").innerText(), /Unknown or ambiguous board/);
    assert.equal(await v.sheet.inputValue(), "out");
    await v.board.selectOption("board:own");
    assert.equal(await v.sheet.inputValue(), "own");
    const missing = await open(t, browser, separate, { ...schematic, board: "board:in", sheet: "none" });
    assert.match(await missing.host.locator(".zpg-stage").innerText(), /Unknown sheet/);
    await missing.board.selectOption("board:out");
    assert.equal(await missing.sheet.inputValue(), "out");
  });

  await t.test("shared sheets keep their order and an automatic sheet is found", async t => {
    const shared = await compile(revise(separateBoards(), m => {
      const [first, out] = m.sheets;
      m.sheets = [first, { id: "both", parts: ["out:upper", "own:upper"] }, out];
    }));
    assert.deepEqual(shared.sheets.map(s => s.id), ["in", "both", "out", "auto0"]);
    const v = await open(t, browser, shared, { ...schematic, board: "board:in" });
    await v.board.selectOption("board:out");
    assert.equal(await v.sheet.inputValue(), "both", "first match in sheet order");
    await v.board.selectOption("board:own");
    assert.equal(await v.sheet.inputValue(), "both", "a shared sheet stays");
    await v.sheet.selectOption("out");
    await v.board.selectOption("board:in");
    await v.board.selectOption("board:out");
    assert.equal(await v.sheet.inputValue(), "both");
    const only = await compile(revise(separateBoards(), m => { m.sheets.pop(); }));
    const auto = await open(t, browser, only, { ...schematic, board: "board:in" });
    await auto.board.selectOption("board:own");
    assert.equal(await auto.sheet.inputValue(), "auto0");
  });

  await t.test("an instance uses the sheet of its design", async t => {
    const data = await compile(revise(twoBoard(), m => {
      m.sheets = ["front", "core"].map(id => ({ id, parts: [id + ":upper", id + ":tap"] }));
    }));
    const v = await open(t, browser, data, { ...schematic, board: "instance:panel" });
    await v.board.selectOption("instance:base");
    assert.equal(await v.sheet.inputValue(), "core");
    await v.sheet.selectOption("front");
    await v.board.selectOption("board:core");
    assert.equal(await v.sheet.inputValue(), "front", "the same design is no board change");
  });

  await t.test("a Checks board button follows, and a picked part keeps its own sheet", async t => {
    const data = await compile(revise(separateBoards(), m => {
      const [first, , own] = m.sheets;
      m.sheets = [first, { id: "first", parts: ["out:upper"] }, { id: "second", parts: ["out:tap"] }, own];
    }));
    const v = await open(t, browser, data, { board: "board:in", view: "checks" });
    await v.host.getByRole("button", { name: "correspondence · matched · board:own" }).click();
    assert.equal(await v.host.getAttribute("data-scope"), "board:own");
    await v.show("schematic");
    assert.equal(await v.sheet.inputValue(), "own");
    await v.show("parts");
    await v.host.locator('.zpg-stage [data-object="out:tap"]').click();
    assert.equal(await v.host.getAttribute("data-scope"), "board:out");
    assert.equal(await v.sheet.inputValue(), "second");
    assert.ok((await v.drawn()).includes("out:tap"));
  });

  await t.test("Parts puts the selected board first, sorts by reference and hides nothing", async t => {
    const data = await compile(revise(separateBoards(), (m, read) => {
      m.blocks[2].assignments = { tap: null };
      // R2 precedes R10 on `out`.
      m.blocks[1].refs = { ...m.blocks[1].refs, upper: "R10" };
      const { value, save } = read("boards/own/board.json");
      value.placements = value.placements.filter((p: { component: string }) => p.component !== "tap");
      save();
    }));
    // R1 and R2 are upper and lower, TP1 to TP3 are input, return and tap.
    const rows = (...boards: string[]) => [...boards.flatMap(b =>
      [...(b === "out" ? ["lower", "upper"] : ["upper", "lower"]), "input", "return", "tap"]
      .map(id => b + ":" + id)).filter(id => id !== "own:tap"), "own:tap"];
    assert.equal(data.parts.find(p => p.id === "own:tap")!.board, null);
    const v = await open(t, browser, data, { board: "board:own", view: "parts" });
    for (const boards of [["own", "in", "out"], ["out", "in", "own"], ["in", "out", "own"]]) {
      await v.board.selectOption("board:" + boards[0]);
      assert.deepEqual(await v.parts(), rows(...boards));
    }
    await v.board.selectOption("");
    assert.deepEqual(await v.parts(), rows("in", "out", "own"));
    await v.host.locator('.zpg-stage [data-object="own:tap"]').click();
    assert.equal(await v.host.getAttribute("data-selected"), "own:tap");
    assert.equal(await v.host.getAttribute("data-scope"), "");
    assert.ok((await v.drawn()).includes("own:tap"));
    await v.show("parts");
    await v.host.locator('.zpg-stage [data-object="out:upper"]').click();
    assert.equal(await v.host.getAttribute("data-scope"), "board:out");
    assert.equal(await v.sheet.inputValue(), "out");
  });
});
