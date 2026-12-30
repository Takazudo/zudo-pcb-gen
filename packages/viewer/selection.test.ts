import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright-core";
import { encode } from "../project/check.ts";
import { divider } from "../project/examples.ts";
import { compileProject, readProject, toView } from "../project/index.ts";

async function sample(version: 1 | 2, change: "initial" | "value" | "replace" | "assign") {
  const { manifestBytes, resources } = divider();
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  manifest.version = version;
  if (change !== "assign") {
    delete manifest.blocks[0].board;
    manifest.boards = [];
  }
  const file = "circuits/divider.json";
  const circuit = JSON.parse(new TextDecoder().decode(resources.get(file)));
  circuit.version = String(version);
  const upper = circuit.components.find((c: { id: string }) => c.id === "upper");
  if (change === "value") upper.value = "33k";
  if (change === "replace") {
    // The replacement keeps the same visible reference, but the old part is gone.
    upper.id = "replacement";
    for (const net of circuit.nets) for (const pin of net.terminals) {
      if (pin.component === "upper") pin.component = upper.id;
    }
  }
  resources.set(file, encode(circuit));
  return toView(await compileProject(await readProject(encode(manifest), resources)));
}

test("schematic part selection follows subscribed revisions", { timeout: 60000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), "selection-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const pack = join(temp, "viewer");
  execFileSync(process.execPath, ["tools/pack-viewer.mjs", pack]);
  const engine = process.env.VIEWER_WEBKIT === "1" ? webkit : chromium;
  const executablePath = engine === webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
  const browser = await engine.launch(executablePath ? { executablePath } : {});
  t.after(() => browser.close());

  for (const version of [1, 2] as const) {
    for (const change of ["value", "replace", "assign"] as const) {
      if (version === 2 && change === "assign") continue; // Circuit 2 is logical only.
      await t.test(`Circuit ${version} · ${change}`, async t => {
        const page = await browser.newPage();
        t.after(() => page.close());
        page.setDefaultTimeout(5000);
        let view = await sample(version, "initial");
        await page.route("**/*", route => {
          switch (new URL(route.request().url()).pathname) {
            case "/": return route.fulfill({ contentType: "text/html", body: `
              <link rel="stylesheet" href="/viewer.css"><div id="root"></div>
              <script type="module">
                import { mount } from "/mount.js";
                mount(document.getElementById("root"), {
                  src: "/view.json", view: "schematic",
                  subscribe(notify) {
                    const refresh = event => notify(event.detail);
                    addEventListener("revision", refresh);
                    return () => removeEventListener("revision", refresh);
                  }
                });
              </script>` });
            case "/view.json": return route.fulfill({ json: view });
            case "/viewer.css": return route.fulfill({ path: join(pack, "viewer.css") });
            case "/mount.js": return route.fulfill({ path: join(pack, "mount.js") });
            default: return route.abort();
          }
        });
        await page.goto("http://127.0.0.1/");
        const host = page.locator(".zpg-viewer");
        await host.locator('svg [data-symbol="stage:upper"] rect').first().click();
        assert.equal(await host.getAttribute("data-selected"), "stage:upper");
        view = await sample(version, change);
        await page.evaluate(revision => {
          window.dispatchEvent(new CustomEvent("revision", { detail: revision }));
        }, view.revision);
        await page.locator(`.zpg-viewer[data-revision="${view.revision.manifest}"]`).waitFor();
        assert.equal(await host.getAttribute("data-selected"), change === "value" ? "stage:upper" : "");
        if (change === "value") assert.equal(await host.locator("h3").innerText(), "R1 · 33k");
      });
    }
  }
});
