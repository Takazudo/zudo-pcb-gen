import { checkNavigation } from "../schematic-layout/navigation.ts";
import { backplane } from "../schematic-layout/examples.ts";
import { checkScene } from "../scene/viewer.ts";
import { verifyViewerAssets } from "./assets.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { chromium, webkit, type Page } from "playwright-core";
import { example } from "../../apps/viewer/src/demo.ts";

before(() => {
  execFileSync(process.execPath,["apps/viewer/build.mjs"],{stdio:"inherit"});
  verifyViewerAssets();
});

for (const surface of ["illustration", "copper", "scene"]) for (const offline of [false,true]) {
  test("production "+(offline?"offline document":"SPA")+" · "+surface, {timeout:90000}, async () => {
    await verifyRoute(surface,offline);
  });
}

async function verifyRoute(surface:string, offline:boolean) {
  const engine = process.env.VIEWER_WEBKIT === "1" ? webkit : chromium;
  const executablePath = engine === webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
  const browser = await engine.launch(executablePath ? {executablePath} : {});
  const errors: string[] = [];
  console.log(engine.name(), browser.version());
  try {
    for (const width of [390,819,820,821,822,1440]) {
      const page = await browser.newPage({viewport:{width,height:900},locale:"en-US",
        colorScheme:"dark",reducedMotion:"reduce",deviceScaleFactor:1,serviceWorkers:"block"});
      page.setDefaultTimeout(4000);
      page.on("pageerror",e => errors.push(e.message));
      page.on("console",m => { if(m.type()==="error") errors.push(m.text()); });
      const entry = offline ? "offline.html" : "index.html";
      const routePath = offline ? "/offline.html" : "/";
      const origin = "http://localhost";
      await page.route("**/*",route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || (url.pathname !== routePath &&
          (offline || !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(url.pathname)))) {
          errors.push("Unexpected request");
          return route.abort();
        }
        const path = url.pathname === "/" ? "/"+entry : url.pathname;
        return route.fulfill({body:readFileSync("apps/viewer/dist"+path),contentType:
          path.endsWith("css")?"text/css":path.endsWith("js")?"text/javascript":"text/html"});
      });
      await page.goto(origin+routePath);
      const loc = (selector:string) => page.locator(selector);
      const button = (name:string) => page.getByRole("button",{name,exact:true}).first();
      const press = (key:string) => page.keyboard.press(key);
      await loc("#stage svg").waitFor();
      const shot = async (name:string) => {
        if (!process.env.VIEWER_SHOTS) return;
        // Keep hover off controls when comparing the SPA and standalone document.
        await page.mouse.move(0,0);
        await page.screenshot({path:"test-results/"+engine.name()+"/"+entry+width+name+".png"});
      };
      assert.equal(await loc("nav").evaluate(e=>getComputedStyle(e).gap),"6px");
      assert.equal(await button("Board").evaluate(e=>e.getBoundingClientRect().height),32);
      assert.equal(await loc("#stage").evaluate(e=>e.getBoundingClientRect().left===0),width<=820);
      if (surface==="copper" || surface==="scene") {
        await (surface==="scene" ? checkScene : checkCopper)(page,shot);
        await page.close();
        assert.deepEqual(errors,[]);
        continue;
      }
      await shot("board");
      await button("PULSE").click();
      await button("Zoom in").click();
      await loc("#stage").focus();
      await press("ArrowRight");
      const transform = () => loc("#stage svg").evaluate(e=> (e as SVGElement).style.transform);
      const before = await transform();
      assert.match(before,/24px.*1.25/);
      await button("F.Cu").click();
      await button("Refresh").click();
      await page.getByText("Current",{exact:true}).waitFor();
      assert.equal(await loc("#stage g[data-net]").count(),2);
      assert.equal(await transform(),before);
      const enable = button("ENABLE");
      await enable.click({button:"right"});
      await page.getByRole("menuitem",{name:"Show on schematic"}).click();
      assert.equal(await loc("#details h3").textContent(),"ENABLE");
      assert.equal(await loc("#stage [aria-pressed=true]").getAttribute("data-net"),"enable");
      await loc('#stage [data-net="pulse"] circle').first().click({button:"right"});
      await page.getByRole("menuitem",{name:"Show on board"}).click();
      assert.equal(await loc("#details h3").textContent(),"PULSE");
      assert.equal(await button("F.Cu").getAttribute("aria-pressed"),"true");
      assert.equal(await loc("#stage [aria-pressed=true]").getAttribute("data-net"),"pulse");
      assert.equal(await transform(),before);
      await shot("revealed");
      await enable.click();
      await press("2");
      await press("1");
      assert.equal(await transform(),before);
      await enable.focus();
      await press("Shift+F10");
      await press("Escape");
      assert.ok(await enable.evaluate(e=>document.activeElement===e));
      await enable.evaluate(e=>e.dispatchEvent(new MouseEvent("contextmenu",{
        bubbles:true,cancelable:true,clientX:innerWidth-1,clientY:innerHeight-1,
      })));
      const box = (await loc("#popup").boundingBox())!;
      assert.ok(box.x>=0 && box.y>=0 && Math.abs(box.x+box.width-width+4)<1 && Math.abs(box.y+box.height-896)<1);
      await shot("edge");
      await press("Escape");
      await button("Application menu").click();
      await press("Enter");
      await press("Escape");
      assert.ok(await loc("#popup").isVisible());
      await press("End");
      await press("Enter");
      assert.ok(await loc("dialog").isVisible());
      await press("Escape");
      await loc("dialog").waitFor({state:"hidden"});
      assert.ok(await button("Application menu").evaluate(e=>document.activeElement===e));
      await press("/");
      await page.keyboard.type("TP3");
      assert.equal(await loc("#nets button").count(),1);
      assert.equal(await loc("#details h3").textContent(),"ENABLE");
      await press("Enter");
      assert.equal(await loc("#details h3").textContent(),"PULSE");
      assert.equal(await loc("#stage [aria-pressed=true]").getAttribute("data-net"),"pulse");
      await shot("search");
      await page.keyboard.type("x");
      assert.equal(await loc("#nets button").count(),0);
      await press("Enter");
      assert.equal(await loc("#details h3").textContent(),"PULSE");
      await press("Escape");
      await button("3D").click();
      await page.getByText(/3D unavailable/).waitFor();
      await button("Checks").click();
      await page.getByText(/have not run/).waitFor();
      await button("Board").click();
      const upload = (text:string) => loc("#file").setInputFiles({name:"drawing.json",mimeType:"application/json",buffer:Buffer.from(text)});
      assert.equal(await button("Fit drawing").innerText(),"125%");
      await upload('{"version":1,"title":"Empty","nets":[]}');
      await page.getByText(/Empty project/).waitFor();
      assert.equal(await button("Fit drawing").innerText(),"100%");
      await shot("empty");
      await upload("{");
      await loc("output").filter({hasText:"Invalid"}).waitFor();
      await upload(example.replace("Beacon","Z".repeat(120)).replace("ENABLE","Q".repeat(150)));
      await loc("#nets button").nth(1).click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await button("Zoom in").click();
      await button("Isolate").click();
      assert.equal(await loc("#stage g[data-net]").count(),1);
      // Exercise the actual reader and a temporarily unreadable browser File.
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
          File.prototype.arrayBuffer = read;
          return new Promise((_,reject) => {
            document.addEventListener("fail-read",()=>reject(Error("Incomplete write")),{once:true});
          });
        };
      });
      await button("Refresh").click();
      await page.getByText("Refreshing…",{exact:true}).waitFor();
      await page.evaluate(()=>document.dispatchEvent(new Event("fail-read")));
      await page.getByText("Stale · Incomplete write").waitFor();
      await shot("stale");
      await button("Refresh").click();
      await page.getByText("Current",{exact:true}).waitFor();
      assert.equal(await loc("#details h3").textContent(),"Q".repeat(150));
      assert.match(await transform(),/1.25/);
      if (width===821) await checkRefreshPage(page);
      await page.close();
      assert.deepEqual(errors,[]);
    }
  } finally { await browser.close(); }
}

async function checkCopper(page:Page, shot:(name:string)=>Promise<void>) {
  const trigger = page.getByRole("button",{name:"Copper inspector"});
  const menu = page.getByRole("button",{name:"Application menu"});
  const press = (key:string)=>page.keyboard.press(key);
  const dialog = page.getByRole("dialog",{name:"Copper inspector"});
  const button = (name:string)=>dialog.getByRole("button",{name,exact:true});
  const svg = dialog.locator("svg");
  const camera = ()=>svg.getAttribute("viewBox");
  const details = dialog.locator(".details");
  const connected = ()=>details.getByText("Connected in model").waitFor();
  const focused = (control:typeof trigger)=>control.evaluate(e=>e===document.activeElement);
  const closed = async (control:typeof trigger)=>{
    await page.locator("dialog.copper").waitFor({state:"detached"});
    assert.ok(await focused(control));
  };
  // Board and illustration have unrelated identities, even with shared pin labels.
  await page.locator('#nets [data-net="pulse"]').click();
  await page.getByRole("button",{name:"Zoom in"}).click();
  const outer = page.locator("#stage svg");
  const original = await outer.getAttribute("style");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await trigger.click();
  await connected();
  assert.ok(await focused(dialog.getByRole("searchbox")));
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
  assert.equal(await svg.evaluate(e=>e.getBoundingClientRect().left===0),page.viewportSize()!.width<=820);
  await shot("copper");
  const checkFocus = [390,1440].includes(page.viewportSize()!.width);
  if (checkFocus) {
    await button("J1.1 · F.Cu").click();
    await button("Fit").click();
    await button("F.Cu").click();
    assert.equal(await svg.locator("[data-selected]").count(),0);
    await svg.focus();
    await press("Shift+F10");
    await dialog.getByRole("menuitem",{name:"Inspect net"}).waitFor();
    await shot("copper-fallback");
    await press("Escape");
    assert.ok(await focused(svg));
    await press("Shift+F10");
    await press("Enter");
    assert.match(await svg.locator("[data-selected] title").textContent()??"",/^GATE · Track · B\.Cu/);
    assert.equal(await button("F.Cu").getAttribute("aria-pressed"),"false");
    await button("F.Cu").click();
  }
  await button("B.Cu").click();
  await page.locator("#viewer").evaluate(root=>{
    root.addEventListener("copper-probe",event=>{
      const {ref,pin,kind,net,layers} = (event as CustomEvent).detail;
      root.setAttribute("data-test-probe",[ref,pin,kind,net,...layers].join("/"));
    });
  });
  await dialog.getByLabel("To pad").selectOption({index:2});
  assert.equal(await button("B.Cu").getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator("#viewer").getAttribute("data-test-probe"),"TP1/1/pad/GATE/B.Cu");
  assert.match(await svg.locator("[data-selected] title").textContent()??"",/TP1\.1/);
  await svg.focus();
  await press("Shift+F10");
  await dialog.getByRole("menuitem",{name:"Trace from pad"}).waitFor();
  await press("Escape");
  assert.ok(await focused(svg));
  await button("Isolate").click();
  await press("=");
  const zoom = await camera();
  await button("Simulate cut").click();
  assert.match(await details.innerText(),/Open · 2 pad groups/);
  assert.match(await details.innerText(),/No copper path/);
  assert.equal(await svg.locator('[data-part="via"]').count(),0);
  assert.equal(await dialog.locator(".legend small").count(),2);
  await shot("copper-cut");
  await button("Restore via").click();
  await connected();
  assert.equal(await camera(),zoom);
  assert.equal(await svg.locator('[data-part="via"]').count(),1);
  await button("Isolate").click();
  await button("Fit").click();
  await svg.locator('g[data-part="pad"]').filter({hasText:"J1.2"}).click();
  assert.equal(await details.locator("h3").innerText(),"CLOCK");
  assert.equal(await button("CLOCK · 2").getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator("#viewer").getAttribute("data-test-probe"),"J1/2/pad/CLOCK/F.Cu");

  const load = (board:string)=>dialog.locator('input[type="file"]').setInputFiles({
    name:"linked.kicad_pcb",mimeType:"text/plain",buffer:Buffer.from(board),
  });
  await load("incomplete");
  await dialog.getByText(/^Invalid/).waitFor();
  assert.equal(await svg.locator("g").count(),0);
  await load(`(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal))
    (net 1 "OTHER") (footprint "Test:Input" (property "Reference" "J1") (at 1 1) (layer "F.Cu")
    (pad "2" smd rect (uuid "a640bf7b-352f-4a37-889b-7750ee499d29")
    (at 0 0) (size 1 1) (layers "F.Cu") (net 1))
    (pad "3" smd rect (at 8 0) (size 1 1) (layers "F.Cu") (net 1)))
    (segment (start 1 1) (end 9 1) (layer "F.Cu") (width 0.25) (net 1)))`);
  await svg.locator('[data-part="pad"]').first().click();
  const position = await camera();
  await page.evaluate(()=>{
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() {
      File.prototype.arrayBuffer = read;
      return Promise.reject(Error("Incomplete save"));
    };
  });
  await button("Refresh").click();
  await dialog.getByText(/^Stale/).waitFor();
  assert.equal(await camera(),position);
  await shot("copper-stale");
  await button("Refresh").click();
  await dialog.getByText(/^linked.kicad_pcb/).waitFor();
  assert.equal(await camera(),position);
  assert.equal(await button("J1.2 · F.Cu").getAttribute("aria-pressed"),"true");
  if (checkFocus) {
    // Remove the active assignment while focus is on its soon-to-expire pad.
    await page.evaluate(()=>{
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function() {
        File.prototype.arrayBuffer = read;
        return new Promise<ArrayBuffer>(resolve=>{
          window.addEventListener("finish-refresh",()=>{
            const board = '(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal)) '+
              '(segment (start 1 1) (end 9 1) (layer "F.Cu") (width 0.25)))';
            resolve(new TextEncoder().encode(board).buffer);
          },{once:true});
        });
      };
    });
    await button("Refresh").click();
    await button("J1.2 · F.Cu").focus();
    await page.evaluate(()=>window.dispatchEvent(new Event("finish-refresh")));
    await dialog.getByText(/^Selection removed/).waitFor();
    assert.ok(await focused(svg));
    const modalOnly = async ()=>{
      await press("2");
      await press("c");
      assert.equal(await page.locator("nav [aria-pressed=true]").innerText(),"Board");
      assert.equal(await page.locator("dialog.copper[open]").count(),1);
    };
    await modalOnly();
    await button("F.Cu").focus();
    await press("Enter");
    assert.ok(await focused(button("F.Cu")));
    await modalOnly();
    // Exercise the shell guard separately from the dialog's key handler.
    await page.evaluate(()=>{
      document.dispatchEvent(new KeyboardEvent("keydown",{key:"2"}));
      document.querySelector<HTMLButtonElement>('nav [aria-haspopup="dialog"]')!.click();
    });
    await modalOnly();
  }
  await press("Escape");
  await closed(trigger);
  assert.equal(await page.locator("#details h3").innerText(),"PULSE");
  assert.equal(await outer.getAttribute("style"),original);

  await menu.click();
  await press("ArrowDown");
  await press("Enter");
  await connected();
  await button("Close").click();
  await closed(menu);
  await page.locator("#stage").focus();
  await press("c");
  assert.equal(await dialog.getByRole("searchbox").inputValue(),"");
  await connected();
  await press("Escape");
  await closed(page.locator("#stage"));
}

// Keep the page-continuity regression in ordinary CI. The expanded viewer
// verification walks all 512 contacts by keyboard at every tested width.
async function checkRefreshPage(page:Page) {
  const {project,network}=await backplane();
  const files = [".kicad_sch",".kicad_pcb",".net"].map(ext=>({
    name:"rack"+ext,mimeType:"application/octet-stream",
    buffer:ext===".net"?Buffer.from(network):Buffer.from(project.original("rack"+ext)),
  }));
  const open = async () => {
    await page.locator("#circuit-files").setInputFiles(files);
    await page.getByText("Current",{exact:true}).waitFor();
  };
  await open();
  await page.keyboard.press("2");
  const picker=page.getByRole("combobox",{name:"Schematic page"});
  await picker.selectOption("63");
  await page.locator('#stage [aria-label="LINK[4]"] circle').first().click();
  await page.getByRole("button",{name:"Zoom in",exact:true}).click();
  await page.getByRole("button",{name:"Refresh"}).click();
  await page.getByText("Current",{exact:true}).waitFor();
  assert.equal(await picker.inputValue(),"63");
  assert.equal(await page.locator("#details h3").textContent(),"LINK[4]");
  assert.equal(await page.getByRole("button",{name:"Fit drawing"}).innerText(),"125%");
  await open();
  assert.equal(await picker.inputValue(),"0");
  assert.equal(await page.locator("#details h3").count(),0);
  assert.equal(await page.getByRole("button",{name:"Fit drawing"}).innerText(),"100%");
  await checkNavigation(page);
}
