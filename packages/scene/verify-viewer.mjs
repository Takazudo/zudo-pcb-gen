import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

// Build the proposed shell wiring in a disposable tree until shared integration.
const root = mkdtempSync(join(tmpdir(),"scene-viewer-"));
const viewer = join(root,"apps/viewer");
const fixture = readFileSync("packages/scene/fixtures/prism.kicad_pcb");
let browser;
try {
  mkdirSync(viewer,{recursive:true});
  for (const path of ["node_modules","packages"]) symlinkSync(resolve(path),join(root,path),"dir");
  for (const path of ["pages","src","zfb.config.json","build.mjs"])
    cpSync("apps/viewer/"+path,join(viewer,path),{recursive:true});
  cpSync("package.json",join(root,"package.json"));
  const entry = join(viewer,"src/viewer.client.tsx");
  const source = readFileSync(entry,"utf8");
  if (!source.includes("features/scene/")) {
    const integrated = 'import { sceneView } from "./features/scene/index.ts";\nconst preview = sceneView();\n'+source
      .replace("stage.replaceChildren();","preview.detach(); stage.replaceChildren();")
      .replace(/if \(view === "3D"\) return stage.append\(node\("p", "3D unavailable[^\n]+/,'if (view === "3D") return preview.mount(stage);');
    assert.match(integrated,/preview.mount/);
    writeFileSync(entry,integrated);
  }
  execFileSync(process.execPath,[join(viewer,"build.mjs")],{cwd:root,stdio:"inherit"});
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  console.log(browser.version());
  for (const width of [390,819,820,821,822,1440]) {
    const page=await browser.newPage({viewport:{width,height:900},reducedMotion:"reduce",locale:"en-US",colorScheme:"dark"});
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",route=>{
      if (route.request().url()!=="http://localhost/") {
        errors.push("Unexpected request");
        return route.abort();
      }
      return route.fulfill({body:readFileSync(join(viewer,"dist/offline.html")),contentType:"text/html"});
    });
    await page.goto("http://localhost/");
    const click=name=>page.getByRole("button",{name,exact:true}).first().click();
    await page.locator("#stage svg").waitFor();
    await click("3D");
    await page.getByText(/3D unavailable/).waitFor();
    const input=page.locator("#stage input");
    const load=buffer=>input.setInputFiles({name:"long".repeat(16)+".kicad_pcb",mimeType:"application/octet-stream",buffer});
    await load(Buffer.from("bad"));
    await page.getByText(/Invalid or unsupported/).waitFor();
    await load(fixture);
    await page.getByText(/40 × 24 × 2 mm/).waitFor();
    const canvas=page.locator("#stage canvas");
    const pixels=()=>canvas.evaluate(c=>c.toDataURL());
    const front=await pixels();
    const rect=await canvas.boundingBox();
    assert.ok(rect.height>160 && rect.width>280);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(await page.locator("#stage button").first().evaluate(b=>getComputedStyle(b).height),"32px");
    if (process.env.VIEWER_SHOTS) await page.screenshot({path:"test-results/scene-"+width+".png"});
    const highlight=page.getByLabel("Highlight PCB net");
    await highlight.selectOption("Lamp");
    assert.ok(front!==await pixels());
    const lit=await pixels();
    await click("Application menu");
    const menu=page.locator("#popup");
    await menu.waitFor({state:"visible"});
    await canvas.click({position:{x:rect.width-40,y:rect.height-40}});
    const dismissed=await menu.isHidden();
    if (!dismissed) await page.keyboard.press("Escape");
    await load(Buffer.from(fixture.toString().replace("start 13 24","start bad 24")));
    await page.waitForFunction(()=>!document.querySelector("#stage [role=status]").textContent.includes("Loading"));
    assert.deepEqual({dismissed,stale:await page.getByText(/Stale/).isVisible(),
      highlight:await highlight.inputValue(),preserved:lit===await pixels()},
      {dismissed:true,stale:true,highlight:"Lamp",preserved:true});
    await highlight.selectOption("");
    assert.ok(front===await pixels());
    await canvas.focus();
    await page.keyboard.press("ArrowRight");
    assert.ok(front!==await pixels());
    await page.keyboard.press("0");
    assert.ok(front===await pixels());
    await click("Rear");
    const rear=await pixels();
    assert.ok(front!==rear);
    await click("Parts");
    assert.ok(rear!==await pixels());
    await click("Mask");
    await canvas.hover();
    const beforeDrag=await pixels();
    await page.mouse.down();
    await page.mouse.move(rect.x+80,rect.y+20);
    await page.mouse.up();
    assert.ok(beforeDrag!==await pixels());
    assert.equal(await page.locator("#stage").evaluate(stage=>stage.onpointermove),null);
    await canvas.focus();
    await page.keyboard.press("+");
    await page.keyboard.press("Shift+ArrowLeft");
    const moved=await pixels();
    await load(Buffer.from("incomplete"));
    await page.getByText(/Stale · Invalid or unsupported/).waitFor();
    assert.ok(moved===await pixels());
    await load(fixture);
    await page.getByText(/40 × 24 × 2 mm/).waitFor();
    await click("Checks");
    assert.equal(await page.locator("#stage").evaluate(stage=>typeof stage.onpointerdown),"function");
    await click("3D");
    assert.ok(moved===await pixels());
    await click("Application menu");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"Application menu");
    assert.deepEqual(errors,[]);
    console.log(width,rect);
    await page.close();
  }
} finally {
  await browser?.close();
  rmSync(root,{recursive:true,force:true});
}
