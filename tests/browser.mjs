import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { approved, verifyAssets } from "../tools/policy.mjs";
import { output } from "../tools/package.mjs";

const files = new Map(Array.from(approved.keys(), name => [name, readFileSync(output + "/" + name)]));
verifyAssets(files);
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  const origin = "http://localhost";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1) || "index.html";
    if (url.origin !== origin || !files.has(name)) {
      errors.push("Unexpected request");
      return route.abort();
    }
    const contentType = name.endsWith(".css") ? "text/css" :
      name.endsWith(".js") ? "text/javascript" : "text/html";
    return route.fulfill({ contentType, body: files.get(name) });
  });
  await page.goto(origin + "/");
  assert.deepEqual(errors, []);
  const outputNode = page.locator("#probe output");
  assert.equal(await outputNode.textContent({ timeout: 3000 }), "0");
  assert.equal(await outputNode.evaluate(el => getComputedStyle(el).columnGap), "6px");
  await page.locator("#probe").dispatchEvent("measure");
  await page.waitForFunction(() => document.querySelector("output")?.textContent === "16750", null, { timeout: 3000 });
  assert.deepEqual(errors, []);
  console.log(`Chromium ${browser.version()} verified client mount, contract, signal and Wind token`);
} finally {
  await browser.close();
}
