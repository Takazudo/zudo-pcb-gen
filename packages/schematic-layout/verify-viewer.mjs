// Test the actual ZFB output through the same file pickers as the user.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright-core";
import { sequencer, compile, backplane, exported } from "./examples.ts";
import { checkNavigation } from "./navigation.ts";
import { verifyViewerAssets } from "../ui/assets.ts";

const engine = process.env.VIEWER_WEBKIT ? webkit : chromium;
const executablePath = engine === chromium ? process.env.CHROME_BIN : process.env.WEBKIT_BIN;
mkdirSync("test-results",{recursive:true});
const root = mkdtempSync(resolve("test-results/schematic-"));
console.log(root);
execFileSync(process.execPath,["apps/viewer/build.mjs"],{stdio:"inherit"});
verifyViewerAssets();
const samples = {divider:await compile("divider"),parallel:await compile("parallel")};
for (const [key,name,sample] of [["sequencer","sequencer",await sequencer()],["backplane","rack",await backplane()]]) {
  samples[key] = {...sample,files:[
    ...[".kicad_sch",".kicad_pcb"].map(ext=>({name:name+ext,buffer:sample.project.original(name+ext)})),
    {name:name+".net",buffer:Buffer.from(sample.network ?? exported)},
  ]};
}
const browser = await engine.launch(executablePath ? {executablePath} : {});
console.log(engine.name(), browser.version());
const errors = [];
const dense = {version:1,title:"Synth matrix",nets:Array.from({length:12},(_,i) => ({
  id:"s"+i,name:"CONTROL_CHANNEL_"+i,layer:i%2?"B.Cu":"F.Cu",
  pins:["PORT_A_PIN","MIDPOINT_","PORT_B_PIN"].map((s,k) => ({label:s+i,x:60+k*220,y:20+i*30})),
}))};
async function verify(width,offline) {
  const page = await browser.newPage({viewport:{width,height:900},colorScheme:"dark",reducedMotion:"reduce",
    locale:"en-US",deviceScaleFactor:1,serviceWorkers:"block"});
  page.on("pageerror",e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const route = offline?"/offline.html":"/";
  const url = "http://localhost"+route;
  await page.route("**/*",r => {
    const u = new URL(r.request().url());
    if (u.origin!=="http://localhost" || (u.pathname!==route &&
        (offline || !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(u.pathname)))) {
      errors.push("Unexpected request");
      return r.abort();
    }
    const path = u.pathname==="/"?"/index.html":u.pathname;
    return r.fulfill({body:readFileSync("apps/viewer/dist"+path),
      contentType:path.endsWith("js")?"text/javascript":path.endsWith("css")?"text/css":"text/html"});
  });
  const loc = s => page.locator(s);
  const btn = name => page.getByRole("button",{name,exact:true}).first();
  const transform = () => loc("#stage svg").evaluate(e=>e.style.transform);
  const press = key => page.keyboard.press(key);
  const upload = data => loc("#file").setInputFiles({name:"test.json",mimeType:"application/json",
    buffer:Buffer.from(typeof data==="string"?data:JSON.stringify(data))});
  const shot = async name => {
    if (!process.env.VIEWER_SHOTS) return;
    await page.mouse.move(0,0);
    await page.screenshot({path:root+"/"+width+(offline?"-offline-":"-spa-")+name+".png"});
  };
  const crossedLabels = () => loc("#stage").evaluate(stage => {
    const labels = [...stage.querySelectorAll("text")].map(el=>el.getBoundingClientRect());
    const wires = [...stage.querySelectorAll("polyline,path")].map(el=>el.getBoundingClientRect());
    return labels.filter(a => wires.some(b=> b.height===0 && b.left<a.right && b.right>a.left &&
      a.top<b.top && b.top<a.bottom)).length;
  });
  const overlaps = () => loc("#stage text").evaluateAll(nodes => {
    const rects = nodes.map(el=>el.getBoundingClientRect());
    const hits = rects.flatMap((a,i) => rects.slice(0,i).filter(b =>
      a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top));
    return hits.length;
  });
  const openFiles = async key => {
    await btn("Application menu").click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem",{name:"Open circuit files…"}).click();
    await (await chooser).setFiles(samples[key].files.map(({name,buffer})=>({
      name,buffer:Buffer.from(buffer),mimeType:"application/octet-stream",
    })));
    await page.getByText("Current",{exact:true}).waitFor();
  };
  await page.goto(url);
  await loc("#stage svg").waitFor();
  await btn("Schematic").click();
  await upload(dense);
  await loc("#stage [data-net=s11]").waitFor();
  assert.equal(await crossedLabels(),0);
  assert.equal(await overlaps(),0);
  assert.equal(await loc("#stage [data-port]").count(),36);
  assert.equal(await loc("#stage text").count(),48);
  assert.equal(await loc("nav").evaluate(el=>getComputedStyle(el).gap),"6px");
  assert.equal(await loc("#stage").evaluate(el=>el.getBoundingClientRect().left===0),width<=820);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await shot("dense");
  await btn("Board").click();
  await openFiles("sequencer");
  const ground = loc('#stage g[aria-label="GND"]');
  await ground.waitFor();
  assert.equal(await ground.locator("circle").count(),3);
  for (const index of [1,2]) {
    await ground.locator("circle").nth(index).click();
    assert.match(await loc("#details p").textContent(),/2 pins$/);
    assert.deepEqual(await loc("#details div").allTextContents(),["J5.4","J6.4"]);
  }
  await btn("Schematic").click();
  assert.equal(await ground.locator("[data-contact]").count(),2);
  await shot("logical-ground");

  // Hold the old structured refresh across an open. The release is an
  // actual successful read that finishes after the replacement is accepted.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = read;
      return new Promise(resolve => { window.releaseOld = () => resolve(read.call(this)); });
    };
  });
  await btn("Refresh").click();
  await page.waitForFunction(()=>!!window.releaseOld);
  await page.getByText("Refreshing…").waitFor();
  const replacement = {version:1,title:"Replacement",nets:[
    {id:"import:0",name:"VIBRATO",layer:"B.Cu",pins:[{label:"X.1",x:60,y:80},{label:"Y.1",x:280,y:80}]},
  ]};
  await upload(replacement);
  await loc("#title").filter({hasText:"Replacement"}).waitFor();
  assert.equal(await loc("#stage [data-symbol]").count(),0);
  assert.equal(await loc("#stage [aria-pressed=true]").count(),0);
  await btn("VIBRATO").click();
  await page.evaluate(async () => {
    window.releaseOld();
    // Drain the pending read and Session continuation before asserting UI state.
    await new Promise(done=>requestAnimationFrame(done));
  });
  assert.equal(await loc("output").textContent(),"Current");
  assert.equal(await loc("#title").textContent(),"Replacement");
  const current = loc('#stage [aria-pressed=true]');
  assert.equal(await current.getAttribute("aria-label"),"VIBRATO");
  assert.equal(await current.locator("[data-port]").count(),2);
  assert.deepEqual(await loc("#details div").allTextContents(),["X.1","Y.1"]);
  await shot("replacement");
  await btn("Board").click();
  assert.equal(await current.locator("circle").first().getAttribute("cx"),"60");
  await btn("Refresh").click();
  await page.getByText("Current",{exact:true}).waitFor();
  await btn("Schematic").click();
  assert.equal(await current.getAttribute("aria-label"),"VIBRATO");
  await btn("Application menu").click();
  await page.getByRole("menuitem",{name:"Load example"}).click();
  await loc("#stage [data-net=pulse]").waitFor();
  assert.equal(await loc("#stage [data-symbol]").count(),0);

  await btn("Board").click();
  await openFiles("backplane");
  await loc("#stage svg").waitFor();
  await btn("Schematic").click();
  const picker = page.getByRole("combobox",{name:"Schematic page"});
  assert.equal(await picker.locator("option").count(),64);
  await btn("Next schematic page").click();
  assert.equal(await picker.inputValue(),"1");
  await btn("Previous schematic page").focus();
  await press("Enter");
  assert.equal(await picker.inputValue(),"0");
  assert.ok(await picker.evaluate(el=>el===document.activeElement));
  const forward = btn("Next schematic page");
  await forward.focus();
  const terminals = new Set();
  for (let i=0;i<64;i++) {
    assert.equal(await picker.inputValue(),String(i));
    assert.equal(await loc("#stage [data-symbol] text").first().getAttribute("aria-label"),"J"+(i+1));
    const ids = await loc("#stage [data-contact]").evaluateAll(nodes=>nodes.map(n=>n.dataset.contact));
    assert.equal(ids.length,8);
    for (const id of ids) terminals.add(id);
    if (i!==63) await press("Enter");
  }
  assert.equal(terminals.size,512);
  assert.ok(await picker.evaluate(el=>el===document.activeElement));
  await loc('#stage text[aria-label="J64"]').waitFor();
  assert.equal(await loc("#stage [data-contact]").count(),8);
  assert.equal(await loc('#stage [aria-label="63 terminals on other pages"]').count(),8);
  await loc('#stage g[aria-label="LINK[4]"] circle').first().click();
  assert.equal(await picker.inputValue(),"63");
  assert.match(await loc("#details p").textContent(),/64 pins$/);
  assert.equal(await overlaps(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await shot("large");
  for (let i=0;i<3;i++) await btn("Zoom in").click();
  const size = await current.locator("[data-contact] text").first().evaluate(el => {
    const box = el.getBoundingClientRect(), viewport = el.closest("svg").parentElement.getBoundingClientRect();
    if (box.left<viewport.left || box.right>viewport.right || box.top<viewport.top || box.bottom>viewport.bottom)
      throw Error("Selected signal label clipped");
    return parseFloat(getComputedStyle(el).fontSize)*el.getScreenCTM().a;
  });
  assert.ok(size>=14,"Signal text at 195% was "+size+" CSS px");
  console.log("Label",width,route,size);
  await shot("large-zoom");
  await loc("#stage").focus();
  await press("ArrowRight");
  const zoom = await transform();
  assert.match(zoom,/24px.*1.953/);
  await btn("Refresh").click();
  await page.getByText("Current",{exact:true}).waitFor();
  assert.equal(await picker.inputValue(),"63");
  assert.equal(await current.getAttribute("aria-label"),"LINK[4]");
  assert.equal(await transform(),zoom);
  await loc('#stage text[aria-label="J64"]').waitFor();
  await shot("refreshed");
  await picker.selectOption("31");
  assert.equal(await transform(),zoom);
  await btn("Fit drawing").click();
  await btn("Isolate").click();
  assert.equal(await picker.inputValue(),"31");
  assert.equal(await current.getAttribute("aria-label"),"LINK[4]");
  assert.equal(await loc("#stage [data-contact]").count(),1);
  await openFiles("backplane");
  assert.equal(await picker.inputValue(),"0");
  assert.equal(await current.count(),0);
  assert.equal(await btn("Fit drawing").innerText(),"100%");
  assert.equal(await loc("#stage [data-contact]").count(),8);
  await loc('#stage text[aria-label="J1"]').waitFor();
  await page.goto(url);
  await loc("#stage svg").waitFor();
  await btn("Schematic").click();
  await upload(dense);
  await loc("#stage [data-net=s11]").waitFor();
  const last = loc("#stage [data-net=s11]");
  await last.focus();
  await press("Enter");
  assert.equal(await last.getAttribute("aria-pressed"),"true");
  await press("Shift+F10");
  const rect = await loc("#popup").boundingBox();
  assert.ok(rect && rect.x>=0 && rect.y>=0 && rect.x+rect.width<=width && rect.y+rect.height<=900);
  await shot("menu");
  await press("Escape");
  assert.ok(await last.evaluate(el=>document.activeElement===el));
  await btn("Zoom in").click();
  await loc("#stage").focus();
  await press("ArrowRight");
  const saved = await transform();
  assert.match(saved,/24px.*1.25/);
  await btn("Board").click();
  await btn("Schematic").click();
  assert.equal(await transform(),saved);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = read;
      return new Promise((_,reject)=>document.addEventListener("fail",()=>reject(Error("Incomplete")),{once:true}));
    };
  });
  await btn("Refresh").click();
  await page.getByText("Refreshing…").waitFor();
  await page.evaluate(()=>document.dispatchEvent(new Event("fail")));
  await page.getByText("Stale · Incomplete").waitFor();
  assert.equal(await last.getAttribute("aria-pressed"),"true");
  await btn("Refresh").click();
  await page.getByText("Current",{exact:true}).waitFor();
  assert.equal(await transform(),saved);
  await upload({...dense,nets:[]});
  await page.getByText(/Empty project/).waitFor();
  await upload("{");
  await loc("output").filter({hasText:"Invalid"}).waitFor();
  const long = "音".repeat(160);
  await upload({...dense,nets:[{...dense.nets[0],name:long,
    pins:Array.from({length:64},(_,i)=>({label:long,x:10,y:i}))}]});
  await loc("[data-port='63']").waitFor();
  assert.equal(await overlaps(),0);
  await loc("[data-port='63'] circle").click();
  assert.equal(await loc("#details h3").textContent(),long);
  await upload({...dense,nets:Array.from({length:40},(_,i) =>
    ({...dense.nets[0], id:"n"+i, name:"BUS["+i+"]"}))});
  const next = page.getByRole("button",{name:/Next net/});
  await next.focus();
  await press("Enter");
  assert.equal(await loc("#details h3").textContent(),"BUS[16]");
  assert.equal(await overlaps(),0);
  await next.click();
  assert.equal(await loc("#details h3").textContent(),"BUS[32]");
  await page.getByRole("button",{name:/Previous net/}).click();
  assert.equal(await loc("#details h3").textContent(),"BUS[31]");
  await press("/");
  await page.keyboard.type("BUS[39]");
  await press("Enter");
  assert.equal(await loc('#stage [aria-pressed=true]').getAttribute("data-net"),"n39");
  await shot("bus");
  await btn("3D").click();
  await page.getByText(/3D unavailable/).waitFor();
  for (const [key,signal] of [["sequencer","STEP[1]"],["parallel","RETURN"],["divider","OUT"]]) {
    await btn("Board").click();
    await openFiles(key);
    const net = loc('#stage g[aria-label="'+signal+'"]');
    await net.waitFor();
    await net.focus();
    await press("Shift+F10");
    await page.getByRole("menuitem",{name:"Show on schematic"}).click();
    assert.equal(await net.getAttribute("aria-pressed"),"true");
    assert.equal(await loc("#stage [data-symbol]").count(),samples[key].sheet.parts.length);
    assert.equal(await overlaps(),0);
    await net.focus();
    const focus = await net.evaluate(el => [getComputedStyle(el).outlineStyle,
      getComputedStyle(el.querySelector("[data-contact] circle")).stroke]);
    assert.deepEqual(focus,["none","rgb(255, 255, 255)"]);
    await shot(key);
    const other = loc('#stage g[data-net][aria-pressed="false"]').first();
    const id = await other.getAttribute("data-net");
    await other.locator("circle").first().click({button:"right"});
    await page.getByRole("menuitem",{name:"Show on board"}).click();
    assert.equal(await loc('#stage [aria-pressed=true]').getAttribute("data-net"),id);
    await press("2");
    await btn("Isolate").click();
    assert.equal(await loc("#stage g[data-net]").count(),1);
  }
  await checkNavigation(page,shot);
  await page.close();
  assert.deepEqual(errors,[]);
  console.log("PASS",width,route);
}
try {
  for (const offline of [false,true]) for (const width of [390,819,820,821,822,1440]) await verify(width,offline);
} finally { await browser.close(); }
