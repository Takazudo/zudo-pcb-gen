// Separate opt-in integration check until the viewer owner enables this renderer.
// Build two copies in a disposable directory. No shared source or asset approval changes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright-core";
import { sequencer, compile, backplane } from "./examples.ts";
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
for (const key of ["divider","parallel","sequencer","backplane"]) {
  const {sheet, board} = key==="sequencer" ? await sequencer() : key==="backplane" ? await backplane() : await compile(key);
  const pair = pairBoard(sheet,board,["sequencer","backplane"].includes(key)?"exact":"local");
  const pads = board.footprints.flatMap(fp => fp.pads);
  const project = axis => {
    const coords = pads.map(p => p.centre[axis]);
    const min = Math.min(...coords), span = Math.max(...coords)-min;
    return point => 60+(point-min)/Math.max(span,1)*(axis==="x"?520:280);
  };
  const x = project("x"), y = project("y");
  // The inspector and search use exactly one entry per logical terminal.
  // Only the board paint pass expands a contact into its physical lands.
  const lands = Object.create(null);
  const nets = sheet.nets.map(net => {
    const physical = lands[net.id] = [];
    const pins = sheet.parts.flatMap(part => part.pins.filter(p => p.net===net.id).map(pin => {
      const matches = pair.onBoard(pin);
      assert.ok(matches.length);
      const centres = matches.map(pad => {
        assert.equal(pair.onSheet(pad),pin);
        return {label:part.ref+"."+pin.number,x:x(pad.centre.x),y:y(pad.centre.y)};
      });
      physical.push(...centres);
      return centres[0];
    }));
    return {...net,layer:"F.Cu",pins};
  });
  samples[key] = {sheet,lands,json:JSON.stringify({version:1,title:key,nets})};
}
const original = readFileSync(client,"utf8");
const marker = '  const sheet = svg("svg",';
const boardPins = "const pins = net.pins.map(";
const start = "\nopen(demo);";
for (const token of [marker,boardPins,start]) assert.equal(original.split(token).length,2);
// A result owns its own binding. Session alone decides which result wins.
// Never infer a structured sheet from the query, filename or net IDs after open.
writeFileSync(client,`import { renderDrawing, renderCircuit } from "./features/schematic/index.ts";
const bindings = new WeakMap();
` + original.replace(marker,`  const binding = bindings.get(session.snapshot);
  if (!board) return stage.append(binding
    ? renderCircuit(binding.sheet,session.selected,isolated,binding.cursor)
    : renderDrawing(nets(),session.selected,isolated));
${marker}`).replace(boardPins,"const pins = (binding?.lands[net.id] ?? net.pins).map(")
  .replace(start,`
const samples = ${JSON.stringify(samples)};
const key = location.search.slice(1);
if (Object.hasOwn(samples,key)) {
  const sample = samples[key];
  const source = browserProject(projectId("fixture"),async () => new TextEncoder().encode(sample.json).buffer);
  open({id:source.id,async read(ticket,signal) {
    const result = await source.read(ticket,signal);
    // Test-only barrier to release an old, successful read after replacement.
    if (window.fixtureRead) await window.fixtureRead();
    if (result.ok) bindings.set(result.snapshot,{sheet:sample.sheet,lands:sample.lands,cursor:{}});
    return result;
  }});
} else open(demo);`));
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
  await page.goto(url+"?sequencer");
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
    window.fixtureRead = () => new Promise(resolve => { window.releaseOld = resolve; });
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

  await page.goto(url+"?backplane");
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
  await picker.selectOption("63");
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
  const zoom = await transform();
  await picker.selectOption("31");
  assert.equal(await transform(),zoom);
  await btn("Fit drawing").click();
  await btn("Isolate").click();
  assert.equal(await picker.inputValue(),"31");
  assert.equal(await current.getAttribute("aria-label"),"LINK[4]");
  assert.equal(await loc("#stage [data-contact]").count(),1);
  await picker.selectOption("0");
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
