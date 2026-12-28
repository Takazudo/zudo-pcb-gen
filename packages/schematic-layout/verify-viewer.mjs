// Separate opt-in integration check until the viewer owner enables this renderer.
// Build two copies in a disposable directory. No shared source or asset approval changes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright-core";
import { sequencer, compile } from "./examples.ts";
import { pairBoard } from "./source.ts";

const engine = process.env.VIEWER_WEBKIT ? webkit : chromium;
const executablePath = engine === chromium ? process.env.CHROME_BIN : process.env.WEBKIT_BIN;
mkdirSync("test-results",{recursive:true});
const root = mkdtempSync(resolve("test-results/schematic-"));
console.log(root);
symlinkSync(resolve("node_modules"),root+"/node_modules","dir");
cpSync("packages",root+"/packages",{recursive:true});
cpSync("apps/viewer",root+"/apps/viewer",{recursive:true,filter:path => !/\/(dist|\.zfb.*)$/.test(path)});
const client = root+"/apps/viewer/src/viewer.client.tsx";
const build = () => execFileSync(process.execPath,["apps/viewer/build.mjs"],{cwd:root,stdio:"inherit"});
build();
cpSync(root+"/apps/viewer/dist",root+"/before",{recursive:true});

// Create same-snapshot board projections for these examples only. Lines in
// the existing board illustration indicate logical membership, never copper.
const samples = {};
for (const key of ["divider","parallel","sequencer"]) {
  const {sheet, board} = key==="sequencer" ? await sequencer() : await compile(key);
  const pair = pairBoard(sheet,board,key==="sequencer"?"exact":"local");
  const pads = board.footprints.flatMap(fp => fp.pads);
  const project = axis => {
    const coords = pads.map(p => p.centre[axis]);
    const min = Math.min(...coords), span = Math.max(...coords)-min;
    return point => 60+(point-min)/Math.max(span,1)*(axis==="x"?520:280);
  };
  const x = project("x"), y = project("y");
  const nets = sheet.nets.map(net => ({
    ...net, layer:"F.Cu",
    pins:sheet.parts.flatMap(part => part.pins.filter(p => p.net===net.id).flatMap(pin =>
      pair.onBoard(pin).map(pad => {
        assert.equal(pair.onSheet(pad),pin);
        return {label:part.ref+"."+pin.number,x:x(pad.centre.x),y:y(pad.centre.y)};
      }))),
  }));
  samples[key] = {sheet,json:JSON.stringify({version:1,title:key,nets})};
}
const original = readFileSync(client,"utf8");
const marker = '  const sheet = svg("svg",';
assert.equal(original.split(marker).length,2);
writeFileSync(client,`import { renderDrawing, renderCircuit } from "./features/schematic/index.ts";
const samples = ${JSON.stringify(samples)};
const sample = samples[location.search.slice(1)];
` + original.replace(marker,`  if (!board) return stage.append(sample
    ? renderCircuit(sample.sheet,session.selected,isolated)
    : renderDrawing(nets(),session.selected,isolated));
${marker}`).replace("encode(example)","encode(sample?.json ?? example)"));
build();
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
  let baseline = true;
  await page.route("**/*",r => {
    const u = new URL(r.request().url());
    if (u.origin!=="http://localhost" || (u.pathname!==route &&
        (offline || !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(u.pathname)))) {
      errors.push("Unexpected request");
      return r.abort();
    }
    const path = u.pathname==="/"?"/index.html":u.pathname;
    return r.fulfill({body:readFileSync(root+(baseline?"/before":"/apps/viewer/dist")+path),
      contentType:path.endsWith("js")?"text/javascript":path.endsWith("css")?"text/css":"text/html"});
  });
  const loc = s => page.locator(s);
  const btn = name => page.getByRole("button",{name,exact:true}).first();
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
  for (const before of [true,false]) {
    baseline = before;
    await page.goto(url);
    await loc("#stage svg").waitFor();
    await btn("Schematic").click();
    await upload(dense);
    await loc("#stage [data-net=s11]").waitFor();
    const count = await overlaps();
    const crossed = await crossedLabels();
    console.log(width,route,before?"before":"after",count,crossed);
    if (before) assert.ok(crossed>0);
    else assert.equal(crossed,0);
    if (before) assert.ok(count>0);
    else {
      assert.equal(count,0);
      assert.equal(await loc("#stage [data-port]").count(),36);
      assert.equal(await loc("#stage text").count(),48);
      assert.equal(await loc("nav").evaluate(el=>getComputedStyle(el).gap),"6px");
      assert.equal(await loc("#stage").evaluate(el=>el.getBoundingClientRect().left===0),width<=820);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await shot(before?"before":"after");
  }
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
  const transform = () => loc("#stage svg").evaluate(e=>e.style.transform);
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
    await page.goto(url+"?"+key);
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
  await page.close();
  assert.deepEqual(errors,[]);
  console.log("PASS",width,route);
}
try {
  for (const offline of [false,true]) for (const width of [390,819,820,821,822,1440]) await verify(width,offline);
} finally { await browser.close(); }
