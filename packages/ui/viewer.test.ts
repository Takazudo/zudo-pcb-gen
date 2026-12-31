import { checkNavigation } from "../schematic-layout/navigation.ts";
import { backplane, compile, sequencer, exported } from "../schematic-layout/examples.ts";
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

for (const surface of ["illustration", "copper", "scene", "routing", "paired", "scene delivery"]) for (const offline of [false,true]) {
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
    const completedDiagnostics:number[]=[];
    const delivery=surface==="scene delivery";
    const widths=delivery ? [offline?821:822,390] : [390,...(surface==="routing"?[499,500,501]:[]),819,820,821,822,1440];
    for (const width of widths) {
      const page = await browser.newPage({viewport:{width,height:900},locale:"en-US",
        colorScheme:"dark",reducedMotion:"reduce",deviceScaleFactor:1,serviceWorkers:"block"});
      page.setDefaultTimeout(4000);
      page.on("pageerror",e => errors.push(e.message));
      page.on("console",m => { if(m.type()==="error") errors.push(m.text()); });
      if (delivery) await page.addInitScript(controlSceneDelivery);
      if (surface==="paired" && width===390) await page.addInitScript(()=>{
        // Exercise the browser's real observer. Resizing the backing store
        // during delivery can cause WebKit to drop the next notification.
        const Native=window.ResizeObserver;
        window.ResizeObserver=class extends Native {
          constructor(callback:ResizeObserverCallback) {
            super((entries,observer)=>{
              const changes=new MutationObserver(()=>{});
              for (const {target} of entries) if (target instanceof HTMLCanvasElement)
                changes.observe(target,{attributeFilter:["width","height"]});
              callback(entries,observer);
              const count=changes.takeRecords().length;
              changes.disconnect();
              if (count) throw Error("Canvas resized during observation");
            });
          }
        };
      });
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
      if (delivery) {
        await checkSceneDelivery(page,width,shot);
        await page.close();
        assert.deepEqual(errors,[]);
        continue;
      }
      if (surface==="paired" || surface==="copper" || surface==="scene" || surface==="routing") {
        if (surface==="paired") await checkPair(page,shot,completedDiagnostics);
        else await (surface==="routing" ? checkRouting : surface==="scene" ? checkScene : checkCopper)(page,shot);
        if (surface==="paired" && width===390) {
          await page.reload();
          await loc("#stage svg").waitFor();
          await checkToolChanges(page,shot);
        }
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
    if (surface==="paired") {
      assert.deepEqual(completedDiagnostics,[390,820,821,1440]);
      console.log("Multi-sheet rejection and recovery",offline?"/offline.html":"/",completedDiagnostics);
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
  assert.ok(await focused(dialog.getByRole("searchbox")));
  assert.match(await dialog.locator(".status").innerText(),/No project board/);
  assert.equal(await svg.locator("g").count(),0);
  await button("Example").click();
  await connected();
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
  const poly = '(gr_poly (pts (xy 2 3) (xy 9 3) (xy 9 5) (xy 2 5)) (fill solid) (layer "F.Cu"))';
  const artwork = '(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal)) '+poly+')';
  if (checkFocus) {
    const pair = `(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
      (net "LINK") (footprint "Lab:Pair" (property "Reference" "J5") (layer "F.Cu") (at 2 4)
        (pad "1" smd rect (at 0 0) (size 2 2) (layers "F.Cu") (net "LINK"))
        (pad "2" smd rect (at 7 0) (size 2 2) (layers "F.Cu") (net "LINK")))`;
    if (page.viewportSize()!.width===390) {
      assert.ok(await details.evaluate(e=>{e.scrollTop=e.scrollHeight;return e.scrollTop>0;}));
    }
    const chooser=page.waitForEvent("filechooser");
    await button("Open PCB").click();
    await (await chooser).setFiles({name:"bridge".repeat(32)+".kicad_pcb",mimeType:"text/plain",
      buffer:Buffer.from(pair+poly.slice(0,-1)+' (net "LINK")))')});
    await button("Partial · LINK · 2").waitFor();
    assert.ok(await details.evaluate(e=>{
      const bounds=e.getBoundingClientRect();
      return e.scrollTop===0 && e.querySelector("h3")!.getBoundingClientRect().top>=bounds.top &&
        e.querySelector("strong")!.getBoundingClientRect().bottom<=bounds.bottom;
    }));
    assert.match(await details.innerText(),/Incomplete geometry[\s\S]*Path unknown/);
    assert.doesNotMatch(await details.innerText(),/Open ·|Connected in model|No copper path/);
    assert.match(await dialog.locator(".status strong").innerText(),/Inspection only.*Copper polygons omitted/);
    assert.equal(await button("Route from pad").count(),0);
    await shot("copper-bridge");
    const report=dialog.locator(".report");
    await report.focus();
    await press("End");
    await page.waitForFunction(()=>{
      const report=document.querySelector(".copper .report")!;
      return report.scrollTop+report.clientHeight>=report.scrollHeight-1;
    });
    assert.ok(await focused(report));
    assert.match(await report.innerText(),/Assigned copper polygons omitted/);
    await dialog.getByRole("searchbox").fill("J5.2");
    await press("Enter");
    assert.match(await svg.locator("[data-selected] title").textContent()??"",/J5\.2/);
    await page.evaluate(()=>{
      const read=File.prototype.arrayBuffer;
      File.prototype.arrayBuffer=function(){
        File.prototype.arrayBuffer=read;
        return Promise.reject(Error("Interrupted read"));
      };
    });
    await button("Refresh").click();
    await dialog.getByText(/^Stale/).waitFor();
    assert.match(await report.innerText(),/Assigned copper polygons omitted/);
    assert.match(await dialog.locator(".status strong").innerText(),/Copper polygons omitted/);
    await button("Refresh").click();
    await dialog.getByText(/^Selection removed · bridge/).waitFor();
    assert.match(await details.innerText(),/Path unknown/);
    await load(pair+")");
    await button("Open · LINK · 2").waitFor();
    assert.match(await details.innerText(),/No copper path/);
    assert.doesNotMatch(await dialog.innerText(),/polygons omitted/);
    const legacy=pair.replace("20260206","20240108").replace('(2 "B.Cu"','(31 "B.Cu"')
      .replaceAll('(net "LINK")','(net 3 "LINK")');
    await load(legacy+poly.slice(0,-1)+' (net 0 "") (net_name "LINK")))');
    await dialog.getByText(/^Invalid .*Net name and code disagree/).waitFor();
    assert.equal(await details.innerText(),"");
    assert.doesNotMatch(await dialog.innerText(),/Open ·|polygons omitted/);
    await shot("copper-conflict");
    await load(artwork);
    await dialog.getByText("Copper polygons omitted · no supported copper").waitFor();
    assert.match(await report.innerText(),/0 assigned nets[\s\S]*Unassigned copper polygons omitted/);
    await shot("copper-artwork");
  }
  await load("incomplete");
  await dialog.getByText(/^Invalid/).waitFor();
  assert.doesNotMatch(await dialog.innerText(),/polygons omitted/);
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
  await button("Example").click();
  await connected();
  await button("Close").click();
  await closed(menu);
  await page.locator("#stage").focus();
  await press("c");
  assert.equal(await dialog.getByRole("searchbox").inputValue(),"");
  await button("Example").click();
  await connected();
  await press("Escape");
  await closed(page.locator("#stage"));

  if (checkFocus) {
    const {ticket,circuit,layout}=generatedExample("divider");
    const result=await generateBoard(ticket,circuit,layout);
    assert.ok(result.ok);
    const unavailable=result.snapshot.data.pcb.text.replace(/\)\s*$/,
      '(segment (start 102 67) (end 104 67) (width 0.25) (layer "In3.Cu") (net 2)))');
    await page.locator("#circuit-files").setInputFiles([circuit,Buffer.from(unavailable)].map((buffer,i)=>({
      name:i?"divider.kicad_pcb":"divider.json",mimeType:"application/octet-stream",buffer,
    })));
    await page.locator("#summary").waitFor();
    await trigger.click();
    const message=dialog.getByText(/Project copper unavailable/);
    await message.waitFor();
    const restriction=dialog.locator(".status strong");
    assert.equal(await restriction.innerText(),"Inspection only · no generation receipt");
    await load(artwork);
    await dialog.getByText("Copper polygons omitted · no supported copper").waitFor();
    assert.match(await restriction.innerText(),/Copper polygons omitted/);
    await button("Project PCB").click();
    await message.waitFor();
    assert.equal(await restriction.innerText(),"Inspection only · no generation receipt");
    assert.doesNotMatch(await dialog.innerText(),/polygons omitted/);
    await shot("copper-return");
    await press("Escape");
  }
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
  await button("Example").click();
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

// Complete the real import during delivery of the existing canvas observer.
// Only the timing of the final manifest result changes.
type Delivery="control"|"direct"|"cancel failure"|"cancel success";
declare global {
  interface Window {
    sceneDelivery:{errors:string[]; release?:()=>void; width:number; during?:number; mode:Delivery; pending?:boolean};
  }
}
function controlSceneDelivery() {
  const state:Window["sceneDelivery"]={errors:[],width:0,mode:"control"};
  window.sceneDelivery=state;
  window.addEventListener("error",event=>state.errors.push(event.message));
  const Native=window.ResizeObserver;
  window.ResizeObserver=class extends Native {
    constructor(callback:ResizeObserverCallback) {
      super((entries,observer)=>{
        callback(entries,observer);
        const entry=entries.find(e=>e.target instanceof HTMLCanvasElement && e.contentRect.width===state.width);
        if (!entry || !state.release) return;
        state.during=entry.contentRect.height;
        if (state.mode.startsWith("cancel")) requestAnimationFrame(()=>{
          state.pending=document.querySelector("#stage [role=status]")!.textContent!.includes("Loading board");
          document.querySelector<HTMLButtonElement>('[data-command="Board"]')!.click();
        });
        const release=state.release;
        delete state.release;
        if (state.mode==="control") requestAnimationFrame(release);
        else release();
      });
    }
  };
}

async function checkSceneDelivery(page:Page,width:number,shot:(name:string)=>Promise<void>) {
  const {ticket,circuit,layout}=generatedExample("divider");
  const matched=width===390;
  const board=await generateBoard(ticket,matched?circuit:Buffer.from(circuit.toString().replace("10k","33k")),layout);
  assert.ok(board.ok);
  await page.locator("#circuit-files").setInputFiles([
    {name:"divider.json",mimeType:"application/json",buffer:circuit},
    {name:"divider.kicad_pcb",mimeType:"application/octet-stream",buffer:Buffer.from(board.snapshot.data.pcb.text)},
  ]);
  const summary=page.locator("#summary");
  await summary.waitFor();
  const button=(name:string)=>page.getByRole("button",{name,exact:true}).first();
  // Compare the same browser's final layout with an out-of-delivery release.
  // Then leave 3D before each kind of queued completion can commit.
  let control:unknown;
  for (const mode of ["control","direct","cancel failure","cancel success"] as const) {
    await page.setViewportSize({width:width-1,height:900});
    if (mode!=="cancel failure")
      await page.locator("#stage circle").filter({hasText:"R1.2"}).first().click();
    await page.evaluate(({width,mode})=>{
      const state=window.sceneDelivery;
      state.width=width;
      state.mode=mode;
      delete state.pending;
      delete state.during;
      const original=crypto.subtle.digest;
      crypto.subtle.digest=async function(algorithm,input) {
        const result=await original.call(this,algorithm,input);
        if (new TextDecoder().decode(input).startsWith('[1,[["file:')) {
          crypto.subtle.digest=original;
          await new Promise<void>(resolve=>{state.release=resolve;});
        }
        return result;
      };
    },{width,mode});
    if (mode==="cancel failure") {
      // Valid import and manifest, but the scene cannot use a missing outline.
      const text=readFileSync("packages/scene/fixtures/prism.kicad_pcb","utf8").replace(/^ \(gr_rect .*$/m,"");
      assert.doesNotMatch(text,/gr_rect/);
      await page.locator("#stage input").setInputFiles({
        name:"empty.kicad_pcb",mimeType:"application/octet-stream",buffer:Buffer.from(text),
      });
    } else await button("3D").click();
    await page.waitForFunction(()=>!!window.sceneDelivery.release);
    const status=await page.locator("#stage [role=status]").elementHandle();
    await page.setViewportSize({width,height:900});
    await page.waitForFunction(()=>window.sceneDelivery.during!==undefined);
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    assert.deepEqual(await page.evaluate(()=>window.sceneDelivery.errors),[]);
    if (mode.startsWith("cancel")) {
      assert.equal(await page.evaluate(()=>window.sceneDelivery.pending),true);
      assert.equal(await page.locator("#stage canvas").count(),0);
      assert.equal(await status.evaluate(s=>s.firstElementChild?.textContent),"3D unavailable");
      assert.equal(await button("Board").evaluate(b=>b===document.activeElement),true);
      continue;
    }
    const message=await status.innerText();
    assert.match(message,/divider\.kicad_pcb/);
    assert.match(message,matched?/R1\.2/:/Cross-probe off/);
    assert.match(await summary.textContent()??"",matched?/Matched/:/Mismatch .*R1 .*10k .*33k.*Physical probes off/);
    assert.equal(await page.getByLabel("Highlight PCB net").inputValue(),matched?"/OUT":"");
    const geometry=await page.locator("#stage canvas").evaluate(c=>{
      const canvas=c as HTMLCanvasElement;
      return {width:canvas.clientWidth,height:canvas.clientHeight,backing:[canvas.width,canvas.height],
        focused:document.activeElement===canvas,during:window.sceneDelivery.during!};
    });
    assert.equal(geometry.width,width);
    assert.ok(geometry.focused && geometry.height>0 && geometry.height<geometry.during);
    assert.deepEqual(geometry.backing,[width,geometry.height]);
    await shot("scene-delivery-"+mode);
    if (mode==="control") {
      control={geometry,message};
      await button("Board").click();
    } else assert.deepEqual({geometry,message},control);
  }
}

async function checkPair(page:Page,shot:(name:string)=>Promise<void>,completedDiagnostics:number[]) {
  const l=(selector:string)=>page.locator(selector);
  const click=(name:string)=>page.getByRole("button",{name,exact:true}).first().click();
  const press=(key:string)=>page.keyboard.press(key);
  const stage=l("#stage"), dialog=l(".copper"), summary=l("#summary");
  const highlight=page.getByLabel("Highlight PCB net");
  const {ticket,circuit,layout}=generatedExample("divider");
  const changed=Buffer.from(circuit.toString().replace("10k","33k"));
  async function generate(data:Buffer) {
    const result=await generateBoard(ticket,data,layout);
    assert.ok(result.ok);
    return result.snapshot.data.pcb.text;
  }
  const original=await generate(circuit), edited=await generate(changed);
  async function open(json=circuit,pcb=original) {
    await click("Application menu");
    const chooser=page.waitForEvent("filechooser");
    await page.getByRole("menuitem",{name:"Open circuit files…"}).click();
    await (await chooser).setFiles([json,Buffer.from(pcb)].map((buffer,i)=>({
      name:i?"divider.kicad_pcb":"divider.json",mimeType:"application/octet-stream",buffer,
    })));
    await summary.waitFor();
    await l("#nets [data-net=middle]").click();
    assert.equal(await l("#details h3").innerText(),"OUT");
  }
  const close=async()=>{
    await press("Escape");
    await dialog.waitFor({state:"detached"});
  };
  const visible=async()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await summary.evaluate(e=>{
      const r=e.getBoundingClientRect(), c=getComputedStyle(e.parentElement!);
      return r.top>=0 && r.bottom<=innerHeight && r.width>0 && e.scrollWidth<=e.clientWidth &&
        e.scrollHeight<=e.clientHeight && c.backgroundColor==="rgb(25, 35, 46)" && c.paddingLeft==="12px";
    }));
  };
  await open();
  await visible();
  assert.equal(await summary.evaluate(e=>getComputedStyle(e).color),"rgb(119, 226, 196)");
  await press("c");
  assert.equal(await dialog.locator(".details h3").innerText(),"/OUT");
  assert.doesNotMatch(await dialog.innerText(),/GATE|Synth breakout/);
  await dialog.getByRole("button",{name:"R1.2 · F.Cu",exact:true}).click();
  const selected=dialog.locator("[data-selected]");
  const pad=await selected.getAttribute("data-selected");
  assert.match(pad!,/^pad:board:/);
  await shot("paired-out");
  await close();
  assert.equal(await stage.locator("circle[data-probed]").getAttribute("data-land"),pad);
  await press("2");
  const terminal=stage.locator("[data-contact][data-probed]");
  assert.equal(await terminal.getAttribute("data-contact"),"pin:upper:res:b");
  await terminal.locator("circle").first().click();
  await press("3");
  await highlight.waitFor();
  assert.equal(await highlight.inputValue(),"/OUT");
  assert.match(await stage.innerText(),/R1\.2/);
  assert.ok(await l("canvas").evaluate(e=>e===document.activeElement));
  if (page.viewportSize()!.width===390) for (const height of [825,900]) {
    await page.setViewportSize({width:390,height});
    await page.waitForFunction(()=>{
      const canvas=document.querySelector("canvas")!;
      return canvas.height===canvas.clientHeight && canvas.width===canvas.clientWidth && canvas.height>0;
    });
  }
  await shot("paired-scene");
  await highlight.selectOption("/GND");
  await click("Board");
  assert.equal(await stage.locator("[aria-pressed=true]").getAttribute("data-net"),"ground");
  await stage.locator("circle").filter({hasText:"R1.2"}).click();
  await click("Copper inspector");
  assert.equal(await selected.getAttribute("data-selected"),pad);
  await click("Example");
  await dialog.getByText("GATE",{exact:true}).first().waitFor();
  await click("J1.1 · F.Cu");
  await click("Project PCB");
  assert.equal(await selected.getAttribute("data-selected"),pad);
  await click("Route RC");
  await dialog.locator(".editor").waitFor();
  await click("Project PCB");
  assert.equal(await dialog.locator(".details h3").innerText(),"/OUT");
  await close();
  assert.equal(await l("#details h3").innerText(),"OUT");
  await open(circuit,edited);
  await visible();
  assert.match(await summary.innerText(),/Mismatch .*R1 .*10k .*33k/);
  await click("Checks");
  assert.deepEqual(await l("#checks h2").allTextContents(),["Read / freshness","Correspondence","Continuity","External checks"]);
  assert.match(await stage.innerText(),/Freshness unknown[\s\S]*R1 .*10k .*33k[\s\S]*have not run/);
  await shot("paired-conflict");
  await click("Copper inspector");
  assert.equal(await dialog.locator(".details h3").count(),0);
  await click("/GND · 2");
  await close();
  assert.equal(await l("#details h3").innerText(),"OUT");
  await click("3D");
  await highlight.waitFor();
  assert.equal(await highlight.inputValue(),"");
  await click("Board");
  await open(changed,edited);
  assert.match(await summary.innerText(),/Matched/);
  assert.doesNotMatch(await summary.innerText(),/Mismatch/);
  const cut=original.replace(/\(via \(at 125 81\)[^]*?\(uuid "[^"]+"\)\)/,"");
  assert.notEqual(cut,original);
  if ([390,1440].includes(page.viewportSize()!.width)) {
    // The front polygon spans the split OUT pads. A separate GND cut remains observable.
    assert.ok(cut.includes('(net 2 "/OUT")'));
    const bridge=cut.replace(/\)\s*$/, `(gr_poly (pts (xy 124.8 71) (xy 125.2 71)
      (xy 125.2 87) (xy 124.8 87)) (stroke (width 0) (type solid)) (fill solid) (layer "F.Cu") (net 2)))`);
    const mixed=bridge.replace(/\(segment \(start 134\.5 71\)[^]*?\(uuid "[^"]+"\)\)/,"");
    assert.notEqual(mixed,bridge);
    await open(circuit,mixed);
    assert.match(await summary.innerText(),/Incomplete geometry/);
    assert.doesNotMatch(await summary.innerText(),/Open |Connected in model/);
    await click("Checks");
    const report=await l("#checks").innerText();
    assert.match(report,/Open \/GND · 2 pad groups[\s\S]*Incomplete geometry[\s\S]*Assigned copper polygons omitted/);
    assert.doesNotMatch(report,/\/OUT · 2 pad groups|Connected in model/);
    await shot("paired-omission");
    await click("Board");
  }
  await open(circuit,cut);
  assert.match(await summary.innerText(),/Open \/OUT · 2 pad groups/);
  await click("Copper inspector");
  assert.match(await dialog.locator(".details").innerText(),/Open · 2 pad groups/);
  await close();
  await page.evaluate(()=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      File.prototype.arrayBuffer=read;
      return Promise.reject(Error("Incomplete group"));
    };
  });
  await click("Refresh");
  await l("output").filter({hasText:"Stale"}).waitFor();
  assert.match(await summary.innerText(),/probes off/);
  await shot("paired-stale");
  await click("Refresh");
  await page.getByText("Current",{exact:true}).waitFor();
  assert.doesNotMatch(await summary.innerText(),/probes off/);
  const width=page.viewportSize()!.width;
  if (![390,820,821,1440].includes(width)) return;
  // Delay the actual scene byte read beyond replacement by a board without
  // an outline or value evidence. Neither result may restore the old scene.
  await page.evaluate(()=>{
    const read=Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer=function(){
      Blob.prototype.arrayBuffer=read;
      return new Promise<ArrayBuffer>(resolve=>{
        window.addEventListener("finish-scene",()=>resolve(read.call(this)),{once:true});
      });
    };
  });
  await click("3D");
  await stage.getByText("Loading board…").waitFor();
  await click("Board");
  const {project}=await sequencer();
  await l("#circuit-files").setInputFiles([".kicad_sch",".kicad_pcb",".net"].map(ext=>({
    name:"sequencer"+ext,mimeType:"application/octet-stream",
    buffer:Buffer.from(ext===".net"?exported:project.original("sequencer"+ext)),
  })));
  await summary.filter({hasText:"Unknown"}).waitFor();
  await click("3D");
  await stage.getByText(/Missing board outline/).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event("finish-scene")));
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(done)));
  assert.match(await stage.innerText(),/Missing board outline/);
  assert.ok(await highlight.isHidden());
  await shot("paired-unavailable");
  await click("Board");
  await open();
  await click("3D");
  await highlight.waitFor();
  assert.equal(await highlight.inputValue(),"/OUT");
  await l("#stage input").setInputFiles({name:"bad.kicad_pcb",mimeType:"text/plain",buffer:Buffer.from("bad")});
  await stage.getByText(/3D unavailable/).waitFor();
  assert.ok(await highlight.isHidden());
  await click("Project PCB");
  await highlight.waitFor();
  assert.equal(await highlight.inputValue(),"/OUT");
  // Supply independently known component metadata to the two-land example.
  // Exact net names have no local slash. A pin targets both occurrences.
  await click("Board");
  const board=Buffer.from(project.original("sequencer.kicad_pcb")).toString()
    .replace('(property "Reference" "J5")','$& (property "Value" "Clock output")')
    .replace('(property "Reference" "J6")','$& (property "Value" "Expander")');
  const group=[".kicad_sch",".kicad_pcb",".net"].map(ext=>({
    name:"sequencer"+ext,mimeType:"application/octet-stream",
    buffer:Buffer.from(ext===".net"?exported.replaceAll("(sheetpath",'(footprint "Lab:Header") (sheetpath'):
      ext===".kicad_pcb"?board:project.original("sequencer"+ext)),
  }));
  await l("#circuit-files").setInputFiles(group.slice(0,2));
  const missing=stage.locator("p").filter({hasText:"Missing sequencer.net."});
  await missing.waitFor();
  assert.match(await missing.innerText(),/KiCad vE S-expression netlist.*same revision.*pin connections/);
  assert.ok(await summary.isHidden());
  assert.equal(await stage.locator("svg").count(),0);
  async function probeRepeatedLand() {
    await l("#circuit-files").setInputFiles(group);
    await summary.filter({hasText:"Matched"}).waitFor();
    await click("Schematic");
    await stage.locator('[aria-label="GND"] [data-contact] circle').last().click();
    await click("Copper inspector");
    assert.equal(await dialog.locator(".details h3").innerText(),"GND");
    assert.equal(await selected.count(),2);
    await dialog.locator('[data-selected]').last().click();
    const occurrence=await selected.getAttribute("data-selected");
    await close();
    await click("Board");
    assert.equal(await stage.locator("circle[data-probed]").getAttribute("data-land"),occurrence);
  }
  await probeRepeatedLand();
  {
    const stem="audio"+"x".repeat(110);
    const files=["tone.kicad_sch",stem+".kicad_pcb",stem+".kicad_sch"].map(name=>({
      name,mimeType:"application/octet-stream",buffer:Buffer.from("x"),
    }));
    for (const name of ["","tone.net",stem+".net"]) {
      const message=name===stem+".net"
        ? "This viewer supports one schematic sheet per import. Selecting a matching .net file "+
          "does not enable multi-sheet import. You can inspect the PCB separately in Copper."
        : "Missing "+stem+".net. A single-sheet import requires a KiCad vE S-expression netlist "+
          "exported from the same revision. This viewer cannot open multiple schematic sheets. "+
          "You can inspect the PCB separately in Copper.";
      await click("Application menu");
      const chooser=page.waitForEvent("filechooser");
      await page.getByRole("menuitem",{name:"Open circuit files…"}).click();
      await (await chooser).setFiles(name?[{...files[0]!,name},...files]:files);
      const warning=stage.locator("p").filter({hasText:message});
      await warning.waitFor();
      assert.ok(await warning.evaluate(e=>e.scrollWidth<=e.clientWidth && e.scrollHeight<=e.clientHeight));
      assert.ok(await summary.isHidden());
      assert.equal(await stage.locator("svg, [data-probed], [data-contact]").count(),0);
      assert.equal(await l("#nets [data-net], #details h3").count(),0);
      await probeRepeatedLand();
    }
    completedDiagnostics.push(page.viewportSize()!.width);
  }

  // A manual board read resolving after dialog replacement cannot select
  // a net on the project, including when both have the same terminal IDs.
  await open();
  await click("Copper inspector");
  await page.evaluate(()=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      File.prototype.arrayBuffer=read;
      return new Promise<ArrayBuffer>(resolve=>{
        window.addEventListener("finish-manual",()=>resolve(read.call(this)),{once:true});
      });
    };
  });
  await dialog.locator('input[type="file"]').setInputFiles({
    name:"manual.kicad_pcb",mimeType:"text/plain",buffer:Buffer.from(edited),
  });
  await dialog.getByText("Loading…").waitFor();
  await close();
  await press("c");
  await page.evaluate(()=>window.dispatchEvent(new Event("finish-manual")));
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(done)));
  assert.equal(await dialog.locator(".details h3").innerText(),"/OUT");
  assert.match(await dialog.locator(".status").innerText(),/divider.kicad_pcb/);
  await close();
}

async function checkToolChanges(page:Page, shot:(name:string)=>Promise<void>) {
  const l=(s:string)=>page.locator(s);
  const btn=(name:string)=>page.getByRole("button",{name,exact:true}).first();
  const press=(key:string)=>page.keyboard.press(key);
  const dialog=l("dialog.copper"), picker=l("#circuit-files"), stage=l("#stage");
  const highlight=page.getByLabel("Highlight PCB net");
  const close=async()=>{
    await press("Escape");
    await dialog.waitFor({state:"detached"});
  };
  const {files}=await compile("divider");
  const pcb=Buffer.from(files[1]!.buffer).toString().replace('(net 0 "")',
    '(net 0 "") (net 4 "SPARE") (segment (start 102 65) (end 105 65) (width 0.3) (layer "F.Cu") (net 4))');
  const group=files.map(({name,buffer},i)=>({
    name,mimeType:"application/octet-stream",buffer:i?Buffer.from(pcb):Buffer.from(buffer),
  }));
  const manual={...group[1]!,name:"manual.kicad_pcb",buffer:Buffer.from((await compile("parallel")).files[1]!.buffer)};
  await picker.setInputFiles(group);
  const pin=stage.locator("circle").filter({hasText:"R1.2"});
  await pin.click();
  await btn("3D").click();
  await highlight.waitFor();
  assert.match(await stage.innerText(),/R1\.2/);
  await highlight.selectOption("SPARE");
  const spare=await stage.innerText();
  const pixels=()=>stage.locator("canvas").evaluate(c=>(c as HTMLCanvasElement).toDataURL());
  const first=await pixels();
  await shot("spare");
  await highlight.selectOption("/IN");
  await highlight.selectOption("SPARE");
  const markerCleared=first===await pixels();
  await btn("Board").click();
  const cleared=await l("#details h3").count()===0;
  await pin.click();
  const opener=l('#nets [data-net="middle"]');
  await opener.focus();
  await press("c");
  await btn("SPARE · 0").click();
  await close();
  const copperCleared=await l("#details h3").count()===0;
  const focus=await opener.evaluate(e=>e===document.activeElement);
  await shot("probe-return");
  await pin.click();
  const svg=stage.locator('g[data-net="middle"]');
  await svg.focus();
  await press("c");
  await btn("/GND · 2").click();
  await close();
  const svgFocus=await svg.evaluate(e=>e===document.activeElement);
  await btn("3D").click();
  const openManual=async()=>{
    await stage.locator("input").setInputFiles(manual);
    await stage.getByText(manual.name,{exact:true}).waitFor();
  };
  await openManual();
  await btn("3D").click();
  await press("3");
  const manualRetained=await stage.getByText(manual.name,{exact:true}).isVisible();
  await btn("Board").click();
  // Start a real group read. Only finish it after a newer explicit choice.
  const delay=async()=>{
    await page.evaluate(()=>{
      const read=File.prototype.arrayBuffer;
      File.prototype.arrayBuffer=function(){
        File.prototype.arrayBuffer=read;
        return new Promise<ArrayBuffer>(resolve=>{
          window.addEventListener("release-project",()=>resolve(read.call(this)),{once:true});
        });
      };
    });
    await picker.setInputFiles(group);
    await l("output").filter({hasText:"Loading"}).waitFor();
  };
  const finish=async()=>{
    await page.evaluate(()=>window.dispatchEvent(new Event("release-project")));
    await l('#nets [data-net="middle"]').waitFor({state:"attached"});
  };
  await delay();
  await btn("3D").click();
  await openManual();
  await highlight.focus();
  await finish();
  assert.ok(await highlight.evaluate(e=>e===document.activeElement));
  const lateScene=await stage.getByText(manual.name,{exact:true}).isVisible();
  await shot("manual-after-read");
  if (lateScene) {
    await btn("Project PCB").click();
    await stage.getByText("divider.kicad_pcb",{exact:true}).waitFor();
  }
  await btn("Board").click();
  await delay();
  await btn("Copper inspector").click();
  await btn("Route RC").click();
  await dialog.locator(".editor").waitFor();
  await finish();
  const lateRoute=await dialog.locator(".editor").isVisible();
  await shot("route-after-read");
  if (lateRoute) {
    await btn("Project PCB").click();
    await dialog.locator(".status").filter({hasText:"divider.kicad_pcb"}).waitFor();
    await close();
  }
  await picker.setInputFiles([group[0]!]);
  await l("output").filter({hasText:"Invalid"}).waitFor();
  const reason=await l("output").innerText();
  await btn("3D").click();
  const invalid=(await stage.innerText()).includes(reason);
  await shot("invalid-project");
  await btn("Board").click();
  const {project,network}=await backplane();
  await picker.setInputFiles([".kicad_sch",".kicad_pcb",".net"].map(ext=>({
    name:"rack"+ext,mimeType:"application/octet-stream",
    buffer:Buffer.from(ext===".net"?network!:project.original("rack"+ext)),
  })));
  await l("#summary").waitFor();
  await btn("Checks").click();
  const report=l("#checks");
  const external=report.getByRole("heading",{name:"External checks"});
  assert.ok(await report.evaluate(e=>e.scrollHeight>e.clientHeight));
  const tab=await report.evaluate(e=>e.tabIndex===0 && document.activeElement===e);
  const distance=()=>external.evaluate(e=>e.getBoundingClientRect().top-e.parentElement!.getBoundingClientRect().top);
  assert.ok(await distance()>await report.evaluate(e=>e.clientHeight));
  await report.hover();
  await page.mouse.wheel(0,Math.round(await distance())-200);
  await page.waitForFunction(()=>{
    const el=document.querySelector("#checks")!;
    const r=el.querySelectorAll("h2")[3]!.getBoundingClientRect(), box=el.getBoundingClientRect();
    return r.top>=box.top && r.bottom<=box.bottom;
  });
  const wheel=await report.evaluate(e=>e.scrollTop>e.clientHeight);
  const reached=await external.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight);
  await shot("checks-scrolled");
  const top=await report.evaluate(e=>e.scrollTop);
  await press("ArrowDown");
  await page.waitForFunction(y=>document.querySelector("#checks")!.scrollTop>y,top);
  const keyboard=await report.evaluate((e,y)=>e.scrollTop>y,top);
  await press("PageDown");
  await page.waitForFunction(y=>document.querySelector("#checks")!.scrollTop>y+100,top);
  const observations={markerCleared,cleared,copperCleared,focus,svgFocus,manualRetained,lateScene,lateRoute,
    invalid,wheel,tab,keyboard,reached,staleLabel:spare.includes("R1.2")};
  assert.deepEqual(observations,{markerCleared:true,cleared:true,copperCleared:true,focus:true,svgFocus:true,
    manualRetained:true,lateScene:true,lateRoute:true,invalid:true,wheel:true,tab:true,keyboard:true,reached:true,staleLabel:false});
}
