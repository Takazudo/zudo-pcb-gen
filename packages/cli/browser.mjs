// External consumer tests only. This module is never packed with the CLI.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, readFileSync, renameSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright-core";

const options = { viewport: { width: 1440, height: 900 }, locale: "en-US",
  colorScheme: "dark", deviceScaleFactor: 1, reducedMotion: "reduce" };
const pad = "pad:front:stage:upper:chip:2";
const host = page => page.locator(".zpg-viewer");
const selected = page => host(page).getAttribute("data-selected");
const picture = async (page, name) => {
  if (!process.env.VIEWER_SHOTS) return;
  await page.mouse.move(0, 0);
  await page.screenshot({ path: "test-results/cli/" + page.context().browser().browserType().name() + "/" + name + ".png" });
};

async function geometry(page, name, width) {
  await page.setViewportSize({ width, height: 900 });
  const trigger = page.getByRole("button", { name: "Application menu" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await menu.waitFor();
  assert.ok(await menu.evaluate(m => m.contains(document.activeElement)));
  const box = await menu.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 900);
  const metrics = await host(page).evaluate(h => {
    const header = h.querySelector("header"), control = h.querySelector("header button");
    const focus = getComputedStyle(document.activeElement);
    return [getComputedStyle(header).backgroundColor, getComputedStyle(header).paddingLeft,
      getComputedStyle(h.querySelector("strong")).color, control.offsetHeight,
      focus.outlineWidth, h.scrollWidth <= h.clientWidth, document.documentElement.scrollWidth <= innerWidth,
      h.querySelector(".zpg-workspace").getBoundingClientRect().bottom <= 900,
      h.querySelector("article").offsetLeft > 0];
  });
  assert.deepEqual(metrics, ["rgb(25, 35, 46)", "12px", "rgb(119, 226, 196)", 32, "2px", true, true, true, width > 820]);
  await picture(page, name + width + "-menu");
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(b => b === document.activeElement));
  await picture(page, name + width + "-populated");
}

async function checkPartial(page, view) {
  const key = "net:_:draft:supply";
  await page.locator('.zpg-viewer[data-revision="' + view.revision.manifest + '"]').waitFor();
  await page.locator("nav [data-view=checks]").click();
  await page.locator('article [data-object="' + key + '"]').click();
  await page.getByText("Unresolved · One known pin · No PCB target").waitFor();
  assert.equal(await selected(page), key);
  assert.equal(await host(page).getAttribute("data-view"), "schematic");
  assert.equal(await host(page).getAttribute("data-scope"), "");
  assert.equal(await page.locator('.zpg-list [data-object="' + key + '"]').innerText(), "IN · Unresolved");
  await page.locator("svg [data-symbol='draft:upper']").waitFor();
  await picture(page, "unresolved");
}

async function staticSite(page, { scratch, demo, data, stale, smoke, logical }) {
  const assets = new Map([["index.html", "text/html"], ["offline.html", "text/html"],
    ["mount.js", "text/javascript"], ["viewer.css", "text/css"], ["view.json", "application/json"]]);
  let prefix;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const path = req.url.split("?")[0];
    if (!prefix || !path.startsWith(prefix)) return res.writeHead(404).end();
    const file = path.slice(prefix.length) || "index.html";
    if (!assets.has(file) || (path.startsWith("/missing/") && file === "view.json")) return res.writeHead(404).end();
    const dir = path.startsWith("/partial/") ? join(scratch, "partial") :
      path.startsWith("/base/") ? join(scratch, "reference") : join(demo, "dist");
    res.setHeader("Content-Type", assets.get(file) + ";charset=utf-8");
    if (path.startsWith("/wrong-module/") && file === "mount.js") return res.end("throw Error('stale module executed')");
    if (path.startsWith("/wrong-style/") && file === "viewer.css") return res.end("body{color:red}");
    res.end(path.startsWith("/old/") && file === "view.json" ? stale : readFileSync(join(dir, file)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const ready = async url => {
    await page.goto(url);
    await page.locator("svg").waitFor();
    assert.equal(await host(page).getAttribute("data-revision"), data.revision.manifest);
    assert.equal(await page.locator("[data-kind=track]").count(), 6);
  };
  try {
    for (const route of smoke ? ["/nested/demo/"] : ["/base/", "/", "/nested/demo/"]) {
      prefix = route;
      await ready(base + route);
      if (!smoke) {
        await page.locator('[data-pick="' + pad + '"]').click();
        assert.equal(await selected(page), pad);
        for (const width of [390, 819, 820, 821, 1440])
          await geometry(page, route === "/" ? "site" : route.split("/")[1], width);
      }
    }
    // This deliberately broken copy must fail even after the root route
    // was exercised. The actual nested index immediately above must pass.
    const nested = base + "/nested/demo/";
    const html = readFileSync(join(demo, "dist/index.html"), "utf8");
    const broken = html.replace('"./view.json?', '"/view.json?');
    assert.notEqual(broken, html);
    await page.route(nested, route => route.fulfill({ contentType: "text/html", body: broken }), { times: 1 });
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().startsWith(base + "/view.json?")),
      page.goto(nested),
    ]);
    assert.equal(response.status(), 404);
    await page.getByText("Unavailable · Missing or stale assets").waitFor();
    assert.equal(await host(page).count(), 0);
    console.log("PASS nested host rejected absolute /view.json");

    if (!smoke) {
      for (const route of ["/old/", "/missing/", "/wrong-module/", "/wrong-style/"]) {
        prefix = route;
        await page.goto(base + route);
        await page.getByText("Unavailable · Missing or stale assets").waitFor();
        assert.equal(await host(page).count(), 0);
        await picture(page, route.split("/")[1]);
      }
    }
    prefix = "/partial/";
    await page.goto(base + prefix);
    await checkPartial(page, logical.view);
    let extra = 0;
    const block = route => {
      if (route.request().resourceType() === "document") return route.continue();
      extra++;
      return route.abort();
    };
    await page.route("**/*", block);
    await page.goto(base + prefix + "offline.html");
    await checkPartial(page, logical.view);
    assert.equal(extra, 0);
    prefix = "/nested/demo/";
    await ready(nested + "offline.html");
    assert.equal(extra, 0);
    await picture(page, "offline");
    await page.unroute("**/*", block);
    if (!smoke) {
      console.log("PASS /, nested, stale/missing and isolated HTTP offline");
      if (process.env.ZPG_NO_FILE === "1") { console.warn("NOT RUN file:// rendering"); return; }
      try {
        await ready(pathToFileURL(join(demo, "dist/offline.html")).href);
        await picture(page, "file");
        console.log("PASS separate file:// offline");
      } catch (error) {
        if (!error.message.includes("ERR_BLOCKED_BY_ADMINISTRATOR")) throw error;
        console.warn("NOT RUN file:// rendering (browser administrator blocked navigation)");
      }
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function watchProject(page, { scratch, demo, cli, smoke, circuit, layout, read, write, moved, logical }) {
  let child;
  async function start(port) {
    child = spawn(cli, ["dev", "--port", String(port)], { cwd: demo, stdio: ["ignore", "pipe", "inherit"] });
    const [chunk] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
    return chunk.toString().trim();
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit", { signal: AbortSignal.timeout(5000) });
      child.kill();
      await exit;
    }
  }
  function replace(file, value) {
    write(file + ".tmp", value);
    renameSync(join(demo, file + ".tmp"), join(demo, file));
  }
  const initial = [circuit, layout, "zpg.json"].map(read);
  const status = page.locator("output");
  const camera = () => page.locator("svg").evaluate(svg => svg.style.transform);
  const valid = () => page.locator("output").filter({ hasText: /^Snapshot / }).waitFor();
  try {
    const url = await start(0);
    for (const name of [".env", "zpg.json", circuit, layout, "dist/view.json", "view.json?file=x"])
      assert.equal((await fetch(url + name)).status, 404);
    assert.equal((await fetch(url + "view.json", { method: "POST" })).status, 403);
    const stream = await fetch(url + "events");
    const reader = stream.body.getReader();
    let body = "";
    while (!body.includes("data: ")) body += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    const revision = JSON.parse(body.split("data: ")[1]);
    assert.deepEqual(Object.keys(revision).sort(), ["epoch", "manifest", "project", "sequence"]);
    assert.deepEqual((await (await fetch(url + "view.json")).json()).revision, revision);
    await page.goto(url);
    await valid();
    await page.reload();
    await valid();
    await page.locator('[data-pick="' + pad + '"]').click();
    await page.locator('[data-layer="B.Cu"]').click();
    await page.getByTitle("Zoom in").click();
    const zoom = await camera();
    assert.match(zoom, /1\.25/);
    const edited = JSON.parse(initial[0]);
    const upper = edited.components.find(p => p.id === "upper");
    for (let i = 1; i <= 20; i++) {
      upper.value = i === 20 ? "33k" : i + "k";
      replace(circuit, edited);
    }
    await page.getByText("R1 · 33k").waitFor();
    assert.equal(await selected(page), pad);
    assert.equal(await camera(), zoom);
    assert.equal(await page.locator('[data-layer="B.Cu"]').getAttribute("aria-pressed"), "false");
    replace(layout, "{");
    await status.filter({ hasText: "Stale snapshot · Load failed" }).waitFor();
    assert.equal((await fetch(url + "view.json")).status, 422);
    assert.ok(await page.getByText("R1 · 33k").isVisible());
    await picture(page, "stale");
    replace(layout, moved);
    await page.getByText(/117, 74 mm/).waitFor();
    await page.locator("nav [data-view=copper]").click();
    for (const [net, count] of [["IN", 2], ["OUT", 2], ["GND", 1]]) {
      await page.getByRole("button", { name: net, exact: true }).click();
      await page.getByText(count === 2 ? "Disconnected · 2 pad groups" : "Connected · 1 pad group").waitFor();
      await picture(page, "groups-" + net);
    }
    replace(layout, initial[1]);
    replace(circuit, initial[0]);
    replace("zpg.json", logical.manifest);
    await checkPartial(page, logical.view);
    const broken = structuredClone(logical.partial);
    delete broken.nets.find(n => n.id === "supply").status;
    replace(logical.file, broken);
    await status.filter({ hasText: "Stale snapshot · Load failed" }).waitFor();
    assert.equal((await fetch(url + "view.json")).status, 422);
    assert.equal(await host(page).getAttribute("data-revision"), logical.view.revision.manifest);
    replace(logical.file, logical.complete);
    await valid();
    assert.equal(await selected(page), "net:_:draft:supply");
    assert.equal(await page.getByText(/One known pin/).count(), 0);
    const repaired = await (await fetch(url + "view.json")).json();
    assert.equal(repaired.version, 2);
    assert(!repaired.diagnostics.some(d => d.category === "intent"));
    assert.notEqual(repaired.revision.manifest, logical.view.revision.manifest);
    console.log("PASS v2 static, HTTP offline, watch, stale 422 and repair");
    if (smoke) return;
    replace("zpg.json", initial[2]);
    await page.locator("nav [data-view=pcb]").click();
    await page.getByLabel("Board", { exact: true }).selectOption("board:front");
    replace(layout, moved);
    // Lose the stream for real, edit while disconnected, then use the
    // browser's automatic EventSource reconnect on the original port.
    await stop();
    await status.filter({ hasText: "Stale snapshot" }).waitFor();
    replace(layout, initial[1]);
    replace(circuit, initial[0]);
    await start(new URL(url).port);
    await valid();
    await page.locator('[data-pick="' + pad + '"]').click();
    await page.getByText("R1 · 10k").waitFor();
    const manifest = JSON.parse(initial[2]);
    manifest.product = "second";
    manifest.circuits[0].file = "circuits/new.json";
    replace("zpg.json", manifest);
    await page.getByText(/Unavailable · Load failed/).waitFor();
    assert.equal(await page.locator("svg").count(), 0);
    replace("circuits/new.json", edited);
    await page.getByText("Zudo PCB · second").waitFor();
    assert.equal(await selected(page), "");
    manifest.boards = [];
    delete manifest.blocks[0].board;
    manifest.sheets = [{ id: "long", parts: ["stage:upper"], title: "Input channel control".repeat(3) }];
    replace("zpg.json", manifest);
    await page.getByText("Circuit only · No PCB available").waitFor();
    await page.locator("nav [data-view=schematic]").click();
    await page.getByLabel("Sheet", { exact: true }).selectOption("long");
    await page.locator("svg").waitFor();
    assert.ok(await page.locator("[data-symbol='stage:upper']").count());
    for (const width of [390, 819, 820, 821, 1440]) await geometry(page, "long", width);
    const stack = join(scratch, "stack");
    cpSync(join(stack, "boards/core"), join(demo, "boards/core"), { recursive: true });
    cpSync(join(stack, "assembly.json"), join(demo, "assembly.json"));
    replace("zpg.json", readFileSync(join(stack, "zpg.json"), "utf8"));
    await page.getByText("Zudo PCB · stack").waitFor();
    await page.getByLabel("Board", { exact: true }).selectOption("instance:panel");
    await page.locator("svg").waitFor();
    await picture(page, "stack");
    console.log("PASS reconnect, invalid project switch, circuit only, long sheet and two boards");
  } finally {
    await stop();
    [circuit, layout, "zpg.json"].forEach((file, i) => write(file, initial[i]));
  }
}

export async function exercise(fixtures) {
  const engine = process.env.VIEWER_WEBKIT === "1" ? webkit : chromium;
  const executablePath = engine === webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
  const browser = await engine.launch(executablePath ? { executablePath } : {});
  try {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(6500);
    console.log(engine.name(), browser.version());
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await staticSite(page, fixtures);
    await watchProject(page, fixtures);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
