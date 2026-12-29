import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { chromium, webkit } from "playwright-core";

export async function verify(scratch, expected, later) {
  const dist = realpathSync(join(scratch, "examples/minimal/doc/dist"));
  const types = {".html":"text/html", ".css":"text/css", ".js":"text/javascript",
    ".json":"application/json", ".svg":"image/svg+xml", ".wasm":"application/wasm"};
  const server = createServer((req,res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      if (path.startsWith("/docs/") && !extname(path) && !path.endsWith("/")) {
        res.writeHead(301, {Location:path + "/"}).end();
        return;
      }
      const file = realpathSync(join(dist, path, path.endsWith("/") ? "index.html" : ""));
      assert(file.startsWith(dist + "/"));
      const bytes = readFileSync(file);
      res.writeHead(200, {"Content-Type":types[extname(file)] ?? "application/octet-stream"}).end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch({ executablePath:engine === chromium ? process.env.CHROME_BIN : process.env.WEBKIT_BIN });
      console.log(engine.name(), browser.version());
      try {
        await exercise(browser, "http://127.0.0.1:" + server.address().port, join(scratch,"shots",engine.name()), expected, later);
      } finally { await browser.close(); }
    }
  } finally { server.close(); }
}

async function exercise(browser, origin, shots, expected, later) {
  const page = await browser.newPage({viewport:{width:1440,height:900}, locale:"en-US", colorScheme:"dark", reducedMotion:"reduce"});
  page.setDefaultTimeout(9000);
  const route = slug => origin + "/docs/project/" + slug + "/";
  const shot = name => page.screenshot({path:join(shots,name + ".png"), animations:"disabled"});
  const requests = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", req => {
    if (req.url().endsWith("/full/view.json")) requests.push(req.frame().url());
  });
  const frame = name => page.frameLocator('iframe[title="Divider ' + name + '"]');
  const diagram = frame("diagram"), board = frame("board");
  const a = diagram.locator(".zpg-viewer"), b = board.locator(".zpg-viewer");
  const ready = root => root.locator(".zpg-stage svg").first().waitFor();
  const search = async () => {
    await page.locator("[data-open-search]:visible").first().click();
    const input = page.locator("[data-search-input]:visible");
    await input.pressSequentially("C/");
    assert.equal(await input.inputValue(), "C/");
    await input.press("Tab");
    await page.keyboard.press("Escape");
    await input.waitFor({state:"hidden"});
  };
  await page.goto(route("control"));
  await search();
  const heading = () => page.locator("h1").first().evaluate(e => {
    const rect = e.getBoundingClientRect();
    return [rect.x,rect.y,getComputedStyle(e).fontSize,getComputedStyle(e).color];
  });
  const control = await heading();
  await shot("control");
  assert.equal(requests.length, 0);
  await page.goto(route("embedded"));
  await ready(a);
  await search();
  assert.deepEqual(await heading(),control);
  await shot("embedded");
  await page.locator('button[aria-label^="Appearance"]:visible:not([aria-disabled=true])').first().click();
  const appearance = page.locator("dialog[open][data-zd-appearance]");
  await appearance.getByText("Light",{exact:true}).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  if (await appearance.isVisible()) await page.keyboard.press("Escape");
  await appearance.waitFor({state:"hidden"});
  await shot("initial");
  assert.deepEqual(requests,[origin + "/boards/diagram.html"]);
  assert.equal(await b.locator("svg,canvas").count(), 0);
  await board.getByText("Load viewer").click();
  await ready(b);
  assert.deepEqual(requests,[origin + "/boards/diagram.html", origin + "/boards/board.html"]);
  const revision = await a.getAttribute("data-revision");
  assert.equal(revision,expected);
  const middle = "net:front:stage:middle";
  for (const viewer of [a,b]) {
    assert.equal(await viewer.getAttribute("data-selected"), middle);
    assert.equal(await viewer.getAttribute("data-revision"), revision);
    assert.match(await viewer.innerText(), /OUT/);
  }
  const drawing = root => root.locator(".zpg-stage");
  const menu = root => root.getByRole("button",{name:"Application menu"});
  await drawing(a).focus();
  const transform = () => a.locator(".zpg-stage svg").first().evaluate(e => e.style.transform);
  const original = await transform();
  for (const key of ["c","3","+","ArrowRight"]) await page.keyboard.press(key);
  assert.equal(await a.getAttribute("data-view"),"schematic");
  assert.equal(await transform(), original);
  assert.equal(await a.locator("nav button").count(),1);
  await menu(a).click();
  assert.equal(await a.getByRole("menuitem").count(),2);
  await page.keyboard.press("ArrowDown");
  assert.equal(await a.locator(":focus").innerText(),"Fit drawing");
  assert(await a.getByRole("menu").evaluate(e=>{
    const box = e.getBoundingClientRect();
    return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight;
  }));
  await shot("menu");
  await page.keyboard.press("Escape");
  assert(await menu(a).evaluate(e=>e===document.activeElement));
  await drawing(b).press("c");
  assert.equal(await b.getAttribute("data-view"),"copper");
  assert.equal(await a.getAttribute("data-view"),"schematic");
  await drawing(b).press("/");
  assert(await b.locator("input").evaluate(e=>e===document.activeElement));
  assert.equal(await b.locator("canvas").count(),0);
  await b.locator('nav [data-view="3d"]').click();
  await b.locator("canvas").waitFor();
  await shot("scene");
  await b.locator('nav [data-view="pcb"]').click();
  for (const colorScheme of ["dark","light"]) {
    await page.emulateMedia({colorScheme});
    for (const width of [390,819,820,821,1440]) {
      await page.setViewportSize({width,height:900});
      await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      for (const viewer of [a,b]) {
        const metrics = await viewer.evaluate(e => {
          const header = e.querySelector("header"), stage = e.querySelector(".zpg-stage");
          return [e.clientWidth, e.scrollWidth, stage.clientHeight, getComputedStyle(header).backgroundColor,
            getComputedStyle(header).paddingLeft, getComputedStyle(header.querySelector("button")).minHeight,
            getComputedStyle(header.querySelector("strong")).color];
        });
        const light = viewer===b && colorScheme==="light";
        console.log(width,colorScheme,...metrics);
        assert(metrics[0]>=260 && metrics[1]<=metrics[0] && metrics[2]>=100);
        assert.deepEqual(metrics.slice(3),[light?"rgb(240, 245, 248)":"rgb(25, 35, 46)", "12px","32px",
          light?"rgb(0, 100, 81)":"rgb(119, 226, 196)"]);
      }
      await shot(colorScheme + width);
    }
  }
  await page.emulateMedia({colorScheme:"dark"});
  const [full] = await Promise.all([
    page.context().waitForEvent("page"),
    b.getByText("Full screen").click(),
  ]);
  const app = full.locator(".zpg-viewer");
  await ready(app);
  assert.equal(full.url(),origin + "/boards/full/");
  for (const key of ["selected","scope","revision","view"])
    assert.equal(await app.getAttribute("data-" + key),await b.getAttribute("data-" + key));
  assert.equal(await app.locator("[data-kind=track]").count(),6);
  assert.equal(await b.locator("[data-kind=track]").count(),6);
  await full.screenshot({path:join(shots,"full.png")});
  await full.close();

  const first = page.locator('iframe[title="Divider diagram"]');
  const centerDiagram = () => first.evaluate(frame =>
    frame.scrollIntoView({block:"center", behavior:"instant"}));
  await centerDiagram();
  const root = diagram.locator("#viewer");
  await root.evaluate((e,data)=>e.viewer.update(data),later);
  assert.equal(await a.getAttribute("data-revision"),later.revision.manifest);
  assert.equal(await b.getAttribute("data-revision"),revision);
  assert(!await a.getByText("Full screen").isVisible());
  await a.locator('select[aria-label=Sheet]').selectOption("input");
  assert(await a.evaluate(e=>e.scrollWidth<=e.clientWidth));
  await shot("long");
  await root.evaluate(e=>e.viewer.update({version:99}));
  assert.match(await a.innerText(),/Stale snapshot/);
  await shot("stale");
  await root.evaluate(e=>e.viewer.load());
  assert.equal(await a.getAttribute("data-revision"),revision);
  assert(await a.getByText("Full screen").isVisible());
  await root.evaluate(e=>{ e.viewer.dispose(); e.viewer.dispose(); });
  assert.equal(await a.count(),0);
  await page.route("**/full/view.json", route => route.fulfill({status:404}));
  await first.evaluate(e=>e.replaceWith(e.cloneNode()));
  await a.getByText(/Unavailable/).waitFor();
  await centerDiagram();
  const retry = diagram.getByRole("button", {name:"Load viewer"});
  // A sticky host header can cover the top of an otherwise visible frame.
  // Check both documents before Playwright's click can scroll the target.
  const unobstructed = await retry.evaluate(button => {
    const frame = window.frameElement;
    const outer = frame.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    for (const x of [rect.left + 4, rect.left + rect.width / 2, rect.right - 4]) {
      for (const y of [rect.top + 1, rect.top + rect.height / 2, rect.bottom - 1]) {
        if (!button.contains(document.elementFromPoint(x, y))) return false;
        if (parent.document.elementFromPoint(outer.left + frame.clientLeft + x,
            outer.top + frame.clientTop + y) !== frame) return false;
      }
    }
    return true;
  });
  assert(unobstructed, "Retry control must be clear of host and viewer overlays");
  await shot("missing");
  await drawing(b).press("c");
  assert.equal(await b.getAttribute("data-view"),"copper");
  await page.unroute("**/full/view.json");
  await retry.click();
  await ready(a);
  assert.equal(await a.getAttribute("data-selected"),middle);
  assert.equal(await b.getAttribute("data-view"),"copper");
  await shot("recovered");
  const navigate = async slug => {
    await page.locator('a[href="/docs/project/' + slug + '"]:visible').first().click();
    await page.waitForURL(url => url.pathname.replace(/\/$/, "") === "/docs/project/" + slug);
  };
  await navigate("control");
  await first.waitFor({state:"detached"});
  const count = requests.length;
  await navigate("embedded");
  await ready(a);
  await board.getByText("Load viewer").waitFor();
  assert.equal(requests.length,count+1);
  assert.equal(await a.count(),1);
  await search();
  await board.getByText("Load viewer").click();
  await ready(b);
  assert.equal(requests.length,count+2);
  await drawing(b).press("+");
  assert.match(await b.locator(".zpg-stage svg").first().evaluate(e=>e.style.transform), /scale\(1\.25\)/);
  assert.equal(await transform(), original);
  await navigate("occurrences");
  const stack = frame("stack").locator(".zpg-viewer");
  await ready(stack);
  assert.equal(await stack.getAttribute("data-selected"),"front:upper");
  assert.equal(await stack.getAttribute("data-scope"),"instance:panel");
  await stack.locator("select[aria-label=Board]").selectOption("instance:base");
  assert.equal(await stack.getAttribute("data-scope"),"instance:base");
  await shot("second-board");
  console.log("PASS", page.url(), "control, embedded and occurrences", shots);
  assert.deepEqual(errors,[]);
}
