import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium, webkit } from "playwright-core";
import { example } from "../viewer/src/demo.ts";

// Run against the actual ZFB production routes. Only the Tauri transport
// is replaced, with an independent event source under test control.
for (const engine of [chromium, webkit]) {
  test(engine.name() + " • live inspection", { timeout: 90000 }, async () => {
    const executablePath = engine === webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
    const browser = await engine.launch(executablePath ? { executablePath } : {});
    console.log(engine.name(), browser.version());
    try {
      for (const width of [390, 819, 820, 821, 822, 1440]) {
        const errors = [];
        const options = { viewport: { width, height: 900 }, reducedMotion: "reduce",
          deviceScaleFactor: 1, colorScheme: "dark", locale: "en-US", serviceWorkers: "block" };
        const page = await browser.newPage(options);
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
        await page.route("**/*", route => {
          const { origin, pathname } = new URL(route.request().url());
          if (origin !== "http://localhost" || (pathname !== "/" &&
              !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(pathname))) {
            errors.push("Unexpected network request");
            return route.abort();
          }
          const file = pathname === "/" ? "/index.html" : pathname;
          return route.fulfill({ body: readFileSync(new URL("./dist" + file, import.meta.url)),
            contentType: file.endsWith("css") ? "text/css" : file.endsWith("js") ? "text/javascript" : "text/html" });
        });
        await page.addInitScript(text => {
          let changed, generation = 0, current = 0;
          window.closedIds = [];
          window.save = next => { text = next; generation++; changed.notify(); };
          window.__TAURI__ = { core: {
            Channel: class { constructor(notify) { this.notify = notify; } },
            async invoke(command, args) {
              if (command === "pick_project") {
                if (window.fail) { window.fail = false; throw Error("Cannot watch"); }
                if (window.cancel) { window.cancel = false; return null; }
                changed = args.changed;
                return ++current;
              }
              if (command === "close_project") { window.closedIds.push(args.id); return; }
              if (args.id !== current || Object.keys(args).length !== 1) throw Error("Wrong capability");
              if (command === "read_project") return [generation, text];
              if (command === "generation") return generation;
              throw Error("Unknown command");
            },
          }};
        }, example);
        await page.goto("http://localhost/");
        const button = name => page.getByRole("button", { name, exact: true }).first();
        const status = prefix => page.waitForFunction(value =>
          document.querySelector("output")?.textContent.startsWith(value), prefix);
        const shot = async state => {
          if (!process.env.DESKTOP_SHOTS) return;
          await page.mouse.move(0, 0);
          await page.screenshot({ path: "test-results/" + engine.name() + "/" + width + "-" + state + ".png" });
        };
        const camera = () => page.locator("#stage svg").evaluate(el => el.style.transform);
        await status("Current");
        await button("Open folder").click();
        await status("Loading");
        await status("Current");
        await page.getByText("Watch · Read only", {exact:true}).waitFor();
        await page.waitForFunction(() => document.activeElement.textContent === "Open folder");
        await page.evaluate(() => { window.fail = true; });
        await page.keyboard.press("Control+o");
        await page.getByRole("dialog", {name: "Open folder"}).waitFor();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement.textContent === "Open folder");
        assert.equal(await button("Open folder").evaluate(el => el.offsetHeight), 32);
        assert.equal(await page.locator("header").evaluate(el => getComputedStyle(el).gap), "6px");
        assert.equal(await page.locator("#stage").evaluate(el => el.offsetLeft === 0), width <= 820);
        await shot("board");
        await button("PULSE").click();
        await button("B.Cu").click();
        await button("Zoom in").click();
        await page.locator("#stage").focus();
        await page.keyboard.press("ArrowRight");
        const before = await camera();
        assert.match(before, /24px.*1\.25/);
        await shot("watch");
        await page.evaluate(() => window.save("{"));
        await status("Stale");
        assert.equal(await camera(), before);
        await shot("stale");
        const update = JSON.parse(example);
        update.title = "Live " + "A".repeat(140);
        update.nets[2].name = "Clock";
        await page.evaluate(text => {
          for (let i = 0; i < 12; i++) window.save("{");
          window.save(text);
        }, JSON.stringify(update));
        await status("Current");
        assert.equal(await camera(), before);
        assert.equal(await button("Clock").getAttribute("aria-pressed"), "true");
        assert.equal(await button("B.Cu").getAttribute("aria-pressed"), "false");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await button("Clock").focus();
        await page.keyboard.press("Shift+F10");
        const popup = await page.locator("#popup").boundingBox();
        assert.ok(popup && popup.x >= 0 && popup.x + popup.width <= width && popup.y + popup.height <= 900);
        await shot("menu");
        await page.keyboard.press("Escape");
        assert.equal(await button("Clock").evaluate(el => el === document.activeElement), true);
        await page.keyboard.press("2");
        await page.locator("svg[aria-label=Schematic] [data-net=pulse]").waitFor();
        await page.keyboard.press("1");
        assert.equal(await camera(), before);
        await page.evaluate(() => { window.cancel = true; });
        await page.keyboard.press("Control+o");
        await page.waitForFunction(() => window.cancel === false);
        assert.equal(await camera(), before);
        await page.evaluate(() => window.save('{"version":1,"title":"Clear","nets":[]}'));
        await status("Selection removed");
        await page.getByText("Empty project · No nets to display").waitFor();
        await shot("empty");
        await page.evaluate(() => window.save("{"));
        await button("Open folder").click();
        await status("Invalid");
        assert.deepEqual(await page.evaluate(() => window.closedIds), [1]);
        assert.equal(await page.locator("#stage svg").count(), 0);
        await page.evaluate(text => window.save(text), example);
        await status("Current");
        assert.equal(await button("B.Cu").getAttribute("aria-pressed"), "true");
        assert.equal(await button("PULSE").getAttribute("aria-pressed"), "false");
        assert.match(await camera(), /scale\(1\)/);
        await page.keyboard.press("3");
        assert.equal(await button("Open folder").count(), 0);
        await page.keyboard.press("1");
        await button("Open folder").waitFor();
        await button("Application menu").click();
        await page.getByRole("menuitem", {name: "Load example"}).click();
        assert.deepEqual(await page.evaluate(() => window.closedIds), [1, 2]);
        await page.getByText("Read only", {exact:true}).waitFor();
        assert.deepEqual(errors, []);
        console.log(width, "OK");
        await page.close();
      }
    } finally { await browser.close(); }
  });
}
