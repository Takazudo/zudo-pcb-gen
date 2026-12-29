import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cornerExample } from "./corner-example.ts";
import { chromium, webkit } from "playwright-core";

// Exercise a disposable ZFB host until the shared shell owns the Copper command.
// Keep this build separate from the approved viewer inventory and its CI job.
function build(root: string) {
  const path = root+"/apps/viewer";
  mkdirSync(path+"/src",{recursive:true});
  for (const name of ["packages","node_modules"]) symlinkSync(resolve(name),root+"/"+name,"dir");
  for (const name of ["pages","build.mjs","zfb.config.json","src/demo.ts","src/manual.tsx","src/viewer.css","src/features"])
    cpSync("apps/viewer/"+name,path+"/"+name,{recursive:true});
  cpSync("apps/viewer/src/viewer.client.tsx",path+"/src/shell.tsx");
  writeFileSync(path+"/src/viewer.client.tsx",`
    import "./shell.tsx";
    import { openCopper } from "./features/copper/index.ts";
    const b = document.createElement("button");
    b.textContent = "Copper";
    b.onclick = () => openCopper();
    document.querySelector("header").append(b);
  `);
  execFileSync(process.execPath,[path+"/build.mjs"],{stdio:"inherit"});
  return path+"/dist";
}

test("copper feature on a disposable ZFB shell and offline build", {timeout:90000},async t=>{
  mkdirSync("test-results",{recursive:true});
  const root = mkdtempSync(resolve("test-results/copper-host-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dist = build(root);
  const engine = process.env.VIEWER_WEBKIT ? webkit : chromium;
  const executablePath = engine===webkit ? process.env.WEBKIT_BIN : process.env.CHROME_BIN;
  const browser = await engine.launch(executablePath?{executablePath}:{});
  t.after(()=>browser.close());
  console.log(engine.name(),browser.version());
  const errors: string[] = [];
  for (const route of ["/","/offline.html"]) for (const width of [390,819,820,821,822,1440]) {
    const page = await browser.newPage({viewport:{width,height:900},deviceScaleFactor:1,
      locale:"en-US",colorScheme:"dark",reducedMotion:"reduce",serviceWorkers:"block"});
    page.setDefaultTimeout(4000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{ if (m.type()==="error") errors.push(m.text()); });
    await page.route("**/*",r=>{
      const url = new URL(r.request().url());
      if (url.origin!=="http://localhost" || (url.pathname!==route &&
        (route!=="/" || !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(url.pathname)))) {
        errors.push("Unexpected request");
        return r.abort();
      }
      const file = url.pathname==="/"?"/index.html":url.pathname;
      return r.fulfill({body:readFileSync(dist+file),contentType:file.endsWith(".css")?"text/css":
        file.endsWith(".js")?"text/javascript":"text/html"});
    });
    await page.goto("http://localhost"+route);
    const trigger = page.getByRole("button",{name:"Copper",exact:true});
    const dlg = page.getByRole("dialog",{name:"Copper inspector"});
    const button = (name:string)=>dlg.getByRole("button",{name,exact:true});
    const press = (key:string)=>page.keyboard.press(key);
    const stage = dlg.locator("svg");
    const details = dlg.locator(".details");
    const shot = async (state:string)=>{
      if (process.env.VIEWER_SHOTS) await page.screenshot({path:"test-results/copper/"+engine.name()+
        (route==="/"?"-web-":"-offline-")+width+"-"+state+".png"});
    };
    await trigger.focus();
    await press("Enter");
    await button("Example").click();
    await dlg.getByText("Connected in model",{exact:true}).waitFor();
    assert.equal(await button("Fit").evaluate(e=>e.getBoundingClientRect().height),32);
    assert.equal(await dlg.locator(".bar").first().evaluate(e=>getComputedStyle(e).gap),"6px");
    assert.equal((await stage.boundingBox())!.x===0,width<=820);
    assert.ok(await dlg.evaluate(e=>e.scrollWidth<=e.clientWidth));
    await shot("baseline");
    await button("Highlight path").click();
    await button("Isolate").click();
    assert.equal(await stage.locator("[data-part=pad]").count(),2);
    await button("+").click();
    await stage.focus();
    await press("ArrowRight");
    const camera = ()=>stage.getAttribute("viewBox");
    const before = await camera();
    await button("Simulate cut").click();
    assert.match(await details.innerText(),/No copper path/);
    assert.match(await details.innerText(),/2 pad groups/);
    assert.ok(await button("Open · GATE · 3").isVisible());
    assert.equal(await stage.locator("[data-part=via]").count(),0);
    await shot("cut");
    const colors = await stage.locator("[data-part=pad] path:first-of-type").evaluateAll(nodes=>
      nodes.map(p=>getComputedStyle(p).stroke));
    const sides = await stage.locator("[data-part=track] path").evaluateAll(nodes=>
      nodes.map(p=>getComputedStyle(p).stroke));
    const keys = await dlg.locator(".legend small").evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).color));
    assert.equal(new Set(keys).size,2);
    assert.deepEqual(new Set(colors),new Set(keys));
    assert.deepEqual(new Set(sides),new Set(keys));
    const track = stage.locator("[data-part=track]").last();
    await track.dispatchEvent("contextmenu",{clientX:100,clientY:160});
    assert.ok(!await dlg.getByRole("menuitem",{name:"Simulate cut"}).isVisible());
    assert.ok(await dlg.getByRole("menuitem",{name:"Restore previous cut"}).isVisible());
    await press("Escape");
    await button("Restore via").click();
    assert.equal(await dlg.locator(".legend").count(),0);
    assert.equal(await camera(),before);
    assert.match(await details.innerText(),/Connected in model/);
    await button("Fit").click();
    await stage.locator("[data-part=pad]").first().click();
    assert.equal(await details.locator("button[aria-pressed=true]").count(),1);
    await button("B.Cu").click();
    const to = dlg.getByLabel("To pad");
    await to.selectOption({index:2});
    assert.equal(await button("B.Cu").getAttribute("aria-pressed"),"true");
    assert.match(await stage.locator("[data-selected] title").textContent()??"",/TP1.1/);
    await stage.focus();
    await press("Shift+F10");
    assert.ok(await dlg.getByRole("menuitem",{name:"Trace from pad"}).isVisible());
    await shot("drawing-menu");
    await press("Escape");
    assert.ok(await stage.evaluate(e=>document.activeElement===e));
    await button("J2.1 · B.Cu").click();
    assert.equal(await button("B.Cu").getAttribute("aria-pressed"),"true");
    await press("/");
    const search = dlg.getByRole("searchbox");
    await search.fill("TP1.1");
    assert.equal(await dlg.locator(".nets button").count(),1);
    await press("Enter");
    assert.match(await details.innerText(),/Monitor · TP1.1/);
    await press("Escape");
    const clock = button("CLOCK · 2");
    await clock.focus();
    await press("Shift+F10");
    await press("Escape");
    assert.ok(await clock.evaluate(e=>e===document.activeElement));
    await clock.evaluate(e=>e.dispatchEvent(new MouseEvent("contextmenu",{
      bubbles:true,cancelable:true,clientX:innerWidth-1,clientY:innerHeight-1})));
    const box = (await dlg.getByRole("menu").boundingBox())!;
    assert.ok(box.x>=4 && box.y>=4 && box.x+box.width<=width-4 && box.y+box.height<=896);
    await shot("menu");
    await press("Enter");
    assert.equal(await details.locator("h3").textContent(),"CLOCK");
    await button("RETURN · 2").click();
    assert.match(await details.innerText(),/Pour/);
    const file = dlg.locator('input[type="file"]');
    const load = (text:string)=>file.setInputFiles({name:"synth.kicad_pcb",mimeType:"text/plain",buffer:Buffer.from(text)});
    const start = '(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal))';
    await load(start+")");
    await dlg.getByText("No supported copper").waitFor();
    await load("bad");
    await dlg.getByText(/^Invalid/).waitFor();
    await shot("invalid");
    await load(start+' (net 1 "'+"long".repeat(50)+'") (segment (start 1 2) (end 2 3) (layer "F.Cu") (width 0.2) (net 1)))');
    await details.locator("h3").waitFor();
    assert.ok(await dlg.evaluate(e=>e.scrollWidth<=e.clientWidth));
    if (width===390 || width===1440) {
      const named = start+' (net 1 "CHECK") (footprint "Lab:A" (property "Reference" "J5") (at 1 1) (layer "F.Cu") '+
        '(pad "3" smd rect (uuid "cac505de-3729-410b-9cda-37ceca649288") (at 0 0) (size 1 1) (layers "F.Cu") (net 1))))';
      await load(named);
      await button("J5.3 · F.Cu").click();
      const position = await camera();
      await page.evaluate(()=>{
        const original = File.prototype.arrayBuffer;
        let fail = true;
        File.prototype.arrayBuffer = function(){
          if (fail) { fail = false; return Promise.reject(Error("Incomplete save")); }
          return original.call(this);
        };
      });
      await button("Refresh").click();
      await dlg.getByText(/^Stale/).waitFor();
      assert.equal(await camera(),position);
      await button("Refresh").click();
      await dlg.getByText(/^synth.kicad_pcb/).waitFor();
      assert.equal(await button("J5.3 · F.Cu").getAttribute("aria-pressed"),"true");
      assert.equal(await camera(),position);
      await page.evaluate(next=>{
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function(){
          File.prototype.arrayBuffer = original;
          return new Promise<ArrayBuffer>(resolve=>{
            window.addEventListener("finish-rename",()=>resolve(new TextEncoder().encode(next).buffer),{once:true});
          });
        };
      },named.replace("CHECK","RENAMED"));
      await button("Refresh").click();
      await button("J5.3 · F.Cu").click({button:"right"});
      const expired = await dlg.getByRole("menuitem",{name:"Inspect net"}).elementHandle();
      await page.evaluate(()=>window.dispatchEvent(new Event("finish-rename")));
      await details.getByText("RENAMED",{exact:true}).waitFor();
      assert.ok(!await dlg.getByRole("menu").isVisible());
      assert.ok(await stage.evaluate(e=>document.activeElement===e));
      await expired.evaluate(e=>(e as HTMLElement).click());
      assert.deepEqual(errors,[]);
      assert.equal(await details.locator("h3").textContent(),"RENAMED");
      assert.equal(await button("J5.3 · F.Cu").getAttribute("aria-pressed"),"true");
      // Reuse the UUID without an assignment. Neither the old object nor an empty net may glow.
      await page.evaluate(next=>{
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function(){
          File.prototype.arrayBuffer = original;
          return Promise.resolve(new TextEncoder().encode(next).buffer);
        };
      },named.replace("(net 1)",""));
      await button("Refresh").click();
      await dlg.getByText(/^Selection removed/).waitFor();
      assert.equal(await stage.locator("[data-selected]").count(),0);
      assert.equal(await details.locator("h3").count(),0);
      assert.equal(await stage.locator("g").getAttribute("opacity"),"0.42");
      assert.equal(await camera(),position);
      await shot("expired");
      await page.evaluate(()=>{
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function(){
          File.prototype.arrayBuffer = original;
          return new Promise<ArrayBuffer>(resolve=>{
            window.addEventListener("release-board",()=>resolve(original.call(this)),{once:true});
          });
        };
      });
      await load(named);
      await dlg.getByText("Loading…").waitFor();
      await shot("loading");
      await load(start+")");
      await dlg.getByText("No supported copper").waitFor();
      await page.evaluate(()=>window.dispatchEvent(new Event("release-board")));
    }
    await load(cornerExample(true));
    await dlg.getByText("Incomplete geometry",{exact:true}).waitFor();
    assert.equal(await stage.locator("[data-part=pad]").count(),1);
    await shot("incomplete");
    await button("Example").click();
    await dlg.getByText("Connected in model",{exact:true}).waitFor();
    await press("Escape");
    await dlg.waitFor({state:"hidden"});
    assert.ok(await trigger.evaluate(e=>e===document.activeElement));
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
