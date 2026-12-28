import { checkNavigation } from "../schematic-layout/navigation.ts";
import { backplane, compile } from "../schematic-layout/examples.ts";
import { example as generatedExample } from "../board-generator/examples.ts";
import { generateBoard } from "../board-generator/index.ts";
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

for (const surface of ["illustration", "copper", "scene", "routing"]) for (const offline of [false,true]) {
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
    for (const width of [390,...(surface==="routing"?[499,500,501]:[]),819,820,821,822,1440]) {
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
      if (surface==="copper" || surface==="scene" || surface==="routing") {
        await (surface==="routing" ? checkRouting : surface==="scene" ? checkScene : checkCopper)(page,shot);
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
      if (width===390 || width===1440) await checkProjectionLabels(page,shot);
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
  assert.equal(await button("Route from pad").count(),0);
  assert.match(await dialog.locator(".status").innerText(),/Inspection only/);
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

async function checkProjectionLabels(page:Page, shot:(name:string)=>Promise<void>) {
  for (const key of ["divider","parallel"] as const) {
    const {files}=await compile(key);
    await page.locator("#circuit-files").setInputFiles(files.map(({name,buffer})=>({
      name,buffer:Buffer.from(buffer),mimeType:"application/octet-stream",
    })));
    await page.locator("#stage text[data-terminal]").first().waitFor();
    await shot(key+"-projection");
    assert.equal(await page.locator("#stage polyline").count(),key==="divider"?3:2);
    const targets:[string,string][] = key==="divider" ? [["TP3.1","OUT"]] : [["C4.1","SIGNAL"],["C4.2","RETURN"]];
    for (const [pin,net] of targets) {
      // A guide should contribute no pixels inside the rendered label.
      const label=page.locator("#stage text").filter({hasText:pin});
      const clip=await label.boundingBox();
      assert.ok(clip);
      const visible=await page.screenshot({clip});
      const hide=await page.addStyleTag({content:"#stage polyline { visibility:hidden }"});
      const hidden=await page.screenshot({clip});
      await hide.evaluate(el=>el.parentNode!.removeChild(el));
      assert.ok(visible.equals(hidden),pin+" obscured by a guide");
      const pad=await page.locator("#stage circle").filter({hasText:pin}).boundingBox();
      assert.ok(pad);
      await page.mouse.click(pad.x+pad.width/2,pad.y+pad.height/2,{button:"right"});
      await page.getByRole("menuitem",{name:"Show on schematic"}).click();
      assert.equal(await page.locator("#details h3").textContent(),net);
      await page.getByRole("button",{name:"Board",exact:true}).click();
    }
  }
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

async function checkRouting(page:Page, shot:(name:string)=>Promise<void>) {
  const width=page.viewportSize()!.width;
  const trigger=page.getByRole("button",{name:"Copper inspector"});
  const d=page.locator("dialog.copper"), svg=d.locator("svg"), panel=d.locator(".editor");
  const camera=()=>svg.getAttribute("viewBox");
  const button=(name:string)=>d.getByRole("button",{name,exact:true});
  const press=(key:string)=>page.keyboard.press(key);
  const accept=button("Accept in memory");
  const ready=()=>panel.locator(".accept:enabled").waitFor();
  const pad=(pin:string)=>svg.locator('[data-part="pad"]').filter({hasText:pin});
  const tracks=svg.locator('[data-part="track"]');
  const menu=d.getByRole("menu");
  const focused=()=>svg.evaluate(e=>document.activeElement===e);
  const footer=d.locator(".status");
  const notice=footer.getByText("Inspection only · no generation receipt",{exact:true});
  const visibleNotice=()=>notice.evaluate(el=>{
    const area=el.closest(".status")!.getBoundingClientRect();
    const range=document.createRange();
    range.selectNodeContents(el);
    const lines=[...range.getClientRects()];
    return lines.length>0 && lines.every(r=>r.height>0 && r.width>0 &&
      r.left>=Math.max(0,area.left) && r.right<=Math.min(innerWidth,area.right) &&
      r.top>=Math.max(0,area.top) && r.bottom<=Math.min(innerHeight,area.bottom) &&
      document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el);
  });
  await trigger.click();
  await d.getByText("Connected in model").waitFor();
  assert.ok(await visibleNotice());
  assert.equal(await button("Route from pad").count(),0);
  const bar=d.locator(":scope > .bar");
  assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth));
  if (width===390) {
    // Host font metrics vary across Linux distributions. Wider labels
    // may wrap the toolbar but must leave every action reachable.
    assert.ok(await bar.evaluate(el=>{
      el.style.fontFamily="monospace";
      try {
        const box=el.getBoundingClientRect();
        return el.scrollWidth<=el.clientWidth && [...el.querySelectorAll("button")].every(b=>{
          const rect=b.getBoundingClientRect();
          return rect.left>=box.left && rect.right<=box.right && rect.bottom<=box.bottom;
        });
      } finally { el.style.removeProperty("font-family"); }
    }));
  }
  await button("Route RC").click();
  await panel.waitFor();
  assert.ok(await notice.isHidden());
  assert.ok(await focused());
  assert.equal(await panel.locator("h3").innerText(),"R8.2 → C4.1");
  assert.equal(await tracks.count(),0);
  assert.equal(await panel.evaluate(e=>getComputedStyle(e).display),width<=820?"grid":"block");
  assert.ok(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth));
  assert.equal(await svg.locator(".substrate text").count(),4);
  assert.ok(await svg.locator(".substrate text").evaluateAll(nodes=>nodes.every(el=>{
    const r=el.getBoundingClientRect();
    return r.height>7 && r.height<32 && r.width<75;
  })));
  await shot("routing");
  await press("p");
  await ready();
  assert.equal(await tracks.count(),0);
  assert.equal(await svg.locator(".proposal line").count(),1);
  assert.match(await panel.innerText(),/Open \/RETURN/);
  await shot("route-preview");
  await accept.click();
  await d.getByText(/revision 1/).waitFor();
  assert.equal(await tracks.count(),1);
  const first=await tracks.locator("path").first().getAttribute("d");
  assert.ok(first);
  assert.equal(await button("Route from pad").count(),0);
  await pad("C4.2").click({button:"right"});
  await menu.getByText("Route from pad").click();
  assert.equal(await panel.locator("h3").innerText(),"C4.2 → R8.1");
  await pad("R8.1").click();
  await ready();
  await accept.click();
  await d.getByText(/revision 2/).waitFor();
  assert.equal(await tracks.count(),2);
  assert.ok((await tracks.locator("path").evaluateAll(paths=>paths.map(p=>p.getAttribute("d")))).includes(first));
  assert.equal(await d.locator(".nets button").filter({hasText:"Open"}).count(),0);
  await shot("route-accepted");
  if (width!==390 && width!==1440) return;

  await button("Route RC").click();
  await panel.waitFor();
  await press("Shift+F10");
  await menu.waitFor();
  await press("Escape");
  assert.ok(await focused() && await panel.isVisible());
  await press("Escape");
  assert.ok(await focused() && await panel.isHidden());
  await button("Route from pad").focus();
  await press("Enter");
  await panel.waitFor();
  await press("Escape");
  assert.ok(await button("Route from pad").evaluate(e=>e===document.activeElement));
  await svg.focus();
  await press("r");
  await panel.waitFor();
  // A drag is a camera operation. Only a click adds a snapped point.
  const point=(x:number,y:number)=>svg.evaluate((s,[x,y]:[number,number])=>{
    const p=new DOMPoint(x,y).matrixTransform((s as SVGSVGElement).getScreenCTM()!);
    return {x:p.x,y:p.y};
  },[x,y] as [number,number]);
  const before=await camera();
  const start=await point(85,87);
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(start.x+14,start.y+9,{steps:4});
  await page.mouse.up();
  assert.notEqual(await camera(),before);
  await press("=");
  const zoom=await camera();
  assert.equal(await panel.locator("li").count(),0);
  await button("Via").click();
  const p=await point(82,86);
  await page.mouse.click(p.x,p.y);
  assert.equal(await panel.locator("li").innerText(),"82, 86 · via");
  await press("Control+z");
  assert.ok(await button("Redo").isEnabled());
  await button("Redo").click();
  await button("Preview").click();
  await panel.getByText(/Return to the front/).waitFor();
  assert.ok(await accept.isDisabled());
  await panel.getByLabel("Y · mm").fill("92");
  await button("Add bend").click();
  await button("Preview").click();
  await ready();
  assert.equal(await svg.locator(".proposal circle").count(),2);
  assert.equal(await svg.locator(".proposal line").count(),3);
  await button("B.Cu").click();
  assert.equal(await svg.locator(".proposal line").count(),2);
  await shot("route-layer");
  await accept.click();
  assert.equal(await camera(),zoom);
  assert.equal(await button("B.Cu").getAttribute("aria-pressed"),"false");
  await button("B.Cu").click();
  assert.equal(await tracks.count(),3);
  assert.equal(await svg.locator('[data-part="via"]').count(),2);
  await button("Simulate cut").click();
  assert.equal(await button("Route from pad").count(),0);
  await button("Restore via").click();
  await button("Route RC").click();
  await panel.waitFor();
  await panel.getByLabel("X · mm").fill("80");
  await button("Add bend").click();
  await button("Preview").click();
  await panel.getByText(/blocked by pad:R8.1/).waitFor();
  assert.ok(await accept.isDisabled());
  await shot("route-blocked");
  await button("Undo").click();
  await button("Auto all").click();
  await ready();
  assert.equal(await svg.locator(".proposal line").count(),2);
  await panel.locator("summary").click();
  await panel.getByLabel("Width").fill("0.1");
  assert.ok(await accept.isDisabled());
  await button("Auto all").click();
  await panel.getByText(/violates minimum rules/).waitFor();
  await button("Cancel").click();
  assert.equal(await tracks.count(),0);
  assert.ok(await focused());
  // The popup must target the clicked pad, even with another pad selected.
  // Playwright dispatchEvent creates a generic Event for contextmenu.
  // Supply the bottom-right coordinates on a real MouseEvent.
  await pad("R8.1").evaluate(el=>el.dispatchEvent(new MouseEvent("contextmenu",{
    bubbles:true,cancelable:true,button:2,clientX:innerWidth-1,clientY:innerHeight-1,
  })));
  const box=await menu.boundingBox();
  assert.ok(box && box.x>=0 && box.y>=0);
  const right=width-box.x-box.width, bottom=900-box.y-box.height;
  assert.ok(right>=3 && right<=5 && bottom>=3 && bottom<=5);
  await shot("route-menu");
  await press("End");
  await press("Home");
  await menu.getByText("Route from pad").click();
  assert.equal(await panel.locator("h3").innerText(),"R8.1 → C4.2");
  // Invalidate the first request while its promise is pending. Only the
  // latest automatic proposal can contribute the second net.
  await panel.evaluate(el=>{
    el.querySelector<HTMLButtonElement>(".preview")!.click();
    el.querySelector<HTMLButtonElement>(".auto")!.click();
  });
  await ready();
  assert.match(await panel.innerText(),/All nets connected/);
  assert.equal(await svg.locator(".proposal line").count(),2);
  await accept.click();
  assert.equal(await tracks.count(),2);
  await d.getByText(/revision 1/).waitFor();
  // A replacement during generation must win even when it uses exactly
  // the same footprint identities and layout as the generated example.
  const {ticket,circuit,layout}=generatedExample("parallel");
  const result=await generateBoard(ticket,circuit,{...layout,segments:[]});
  assert.ok(result.ok);
  await d.evaluate(el=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function() {
      File.prototype.arrayBuffer=read;
      return new Promise<ArrayBuffer>((resolve,reject)=>{
        window.addEventListener("read-snapshot",()=>read.call(this).then(resolve,reject),{once:true});
      });
    };
    el.querySelector<HTMLButtonElement>(".practice")!.click();
  });
  await d.locator('input[type="file"]').setInputFiles({
    name:"synthetic-parallel-"+"long-name-".repeat(11)+".kicad_pcb",
    mimeType:"text/plain",buffer:Buffer.from(result.snapshot.data.pcb.text),
  });
  await d.getByText(/^Loading/).waitFor();
  await shot("route-loading");
  await page.evaluate(()=>window.dispatchEvent(new Event("read-snapshot")));
  await d.getByText(/^synthetic-parallel/).waitFor();
  assert.match(await footer.innerText(),/Inspection only/);
  assert.ok(await visibleNotice());
  if (width===390) {
    // The full filename and the final warning stay reachable without
    // scrolling the import restriction out of view.
    const report=footer.locator(".report");
    await d.locator(".details button").last().focus();
    await press("Tab");
    assert.ok(await report.evaluate(e=>document.activeElement===e && e.scrollHeight>e.clientHeight));
    await press("End");
    await page.waitForFunction(()=>{
      const e=document.querySelector(".copper .report")!;
      return e.scrollTop+e.clientHeight>=e.scrollHeight-1;
    });
    assert.ok(await visibleNotice());
    await shot("route-readonly-end");
    await press("Home");
    await page.waitForFunction(()=>document.querySelector(".copper .report")!.scrollTop===0);
    assert.ok(await visibleNotice());
  }
  await svg.focus();
  await press("r");
  assert.ok(await panel.isHidden());
  assert.equal(await button("Route from pad").count(),0);
  await pad("R8.2").click({button:"right"});
  assert.equal(await menu.getByText("Route from pad").count(),0);
  await press("Escape");
  await shot("route-readonly");
  assert.ok(await d.evaluate(e=>e.scrollWidth<=e.clientWidth));
  await press("Escape");
  await d.waitFor({state:"detached"});
  assert.ok(await trigger.evaluate(e=>document.activeElement===e));
}
