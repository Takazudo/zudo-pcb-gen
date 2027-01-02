import { assemblyBrowser, occurrenceFocus, stackSample } from "./assembly.browser.ts";
import { fineInspector, touchInspector } from "./touch.browser.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { cpSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, webkit, type Page } from "playwright-core";
import { example } from "../../apps/viewer/src/demo.ts";
import { divider, twoBoard } from "../project/examples.ts";
import { compileProject, readProject, toView, type View as ProjectView } from "../project/index.ts";
import { encode } from "../project/check.ts";
import type { mount } from "./mount.ts";

type Handle=ReturnType<typeof mount>;
declare global {
  interface Window { mount:typeof mount; a:Handle; b:Handle; notify:(r:ProjectView["revision"])=>void; }
}
const upper="pad:front:stage:upper:chip:2", tap="pad:front:stage:tap:probe:1";
async function sample(change:string) {
  const spare=change==="repeated" || change==="reassigned";
  const multi=spare || change==="linked";
  const {manifestBytes,resources}=(multi?twoBoard:divider)();
  const decode=(bytes:Uint8Array)=>JSON.parse(new TextDecoder().decode(bytes));
  const manifest=decode(manifestBytes);
  const file=spare?"assembly.json":change==="moved" || change==="swapped"?"boards/front/board.json":"circuits/divider.json";
  const obj=decode(resources.get(file)!);
  if (spare) obj.instances.push({id:"spare",design:change==="reassigned"?"core":"front"});
  if (change==="swapped") {
    const feed=obj.segments.find((s:{id:string})=>s.id==="feed");
    const drain=obj.segments.find((s:{id:string})=>s.id==="drain");
    [feed.id,drain.id]=[drain.id,feed.id];
  }
  if (change==="references") {
    for (const c of obj.components) {
      if (c.id==="upper") c.ref="R12345";
      if (c.id==="lower") c.ref="R98765";
    }
  }
  if (change==="moved") obj.placements.find((p:{component:string})=>p.component==="upper").at[1]="74";
  if (change==="value") obj.components.find((c:{id:string})=>c.id==="upper").value="33k";
  if (change==="circuit") {manifest.boards=[];delete manifest.blocks[0].board;}
  if (change==="pages") {
    manifest.boards=[];
    manifest.blocks=["first","second","third"].map(id=>({id,circuit:"divider"}));
  }
  if (change==="long") manifest.sheets=[{id:"input",title:"Input channel control".repeat(2),parts:["stage:upper"]}];
  if (change!=="base") resources.set(file,encode(obj));
  return toView(await compileProject(await readProject(encode(manifest),resources)));
}

const engine=process.env.VIEWER_WEBKIT==="1"?webkit:chromium;
const executablePath=engine===webkit ? process.env.WEBKIT_BIN:process.env.CHROME_BIN;
const shots=async(page:Page,label:string)=>{
  if (process.env.VIEWER_SHOTS) {
    await page.mouse.move(0,0);
    await page.screenshot({path:"test-results/fullset/"+engine.name()+"/"+label+".png"});
  }
};

// Top-level tests can be selected by name and still run when the staged build
// below fails. Serve the mount sources with types stripped instead of packing.
async function keyboardHost(t:TestContext, view:"pcb"|"schematic"|"guides") {
  const html='<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/packages/viewer/viewer.css">'+
    '<style>body{margin:0}</style><form><div id="a"></div></form>'+
    '<script type="module">import {mount} from "/packages/viewer/mount.ts";window.mount=mount</script>';
  const server=createServer((req,res)=>{
    const send=(type:string,text:string)=>{res.setHeader("Content-Type",type+";charset=utf-8");res.end(text);};
    const url=req.url!;
    if (url==="/") return send("text/html",html);
    if (url==="/packages/viewer/viewer.css") return send("text/css",readFileSync("."+url,"utf8"));
    if (/^\/(packages|apps)\/[\w/-]+\.ts$/.test(url))
      return send("text/javascript",stripTypeScriptTypes(readFileSync("."+url,"utf8")));
    res.writeHead(404).end();
  });
  await new Promise<void>(ready=>server.listen(0,"127.0.0.1",ready));
  t.after(()=>server.close());
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const browser=await engine.launch(executablePath?{executablePath}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:"en-US",colorScheme:"dark",reducedMotion:"reduce"});
  page.setDefaultTimeout(3500);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:"+address.port+"/");
  await page.waitForFunction(()=>!!window.mount);
  await page.evaluate(({data,view})=>{
    const form=document.querySelector("form")!;
    form.onsubmit=e=>{e.preventDefault();form.dataset.submitted=String(Number(form.dataset.submitted ?? 0)+1);};
    window.a=window.mount(document.getElementById("a")!,{data,view,height:850});
  },{data:await sample("base"),view});
  return {page,errors,viewer:page.locator("#a .zpg-viewer"),form:page.locator("form")};
}

test("stock viewer keyboard: pin search Enter stays out of the host form",{timeout:30000},async t=>{
  const {page,errors,viewer,form}=await keyboardHost(t,"pcb");
  const search=viewer.locator("input");
  await search.fill("R1.2");
  await search.press("Enter");
  assert.equal(await viewer.getAttribute("data-selected"),"pin:stage:upper:res:b");
  assert.equal(await form.getAttribute("data-submitted"),null);
  // Positive control: the same counter records a submit by the host itself.
  await form.evaluate(f=>(f as HTMLFormElement).requestSubmit());
  assert.equal(await form.getAttribute("data-submitted"),"1");
  await shots(page,"keyboard-search");
  assert.deepEqual(errors,[]);
});

for (const [view,selector] of [
  ["schematic",'[data-contact="pin:stage:upper:res:b"] circle'],
  ["guides",'text[data-pick="'+upper+'"]'],
] as const) test("stock viewer keyboard: "+view+" menu Escape returns focus to the stage",{timeout:30000},async t=>{
  const {page,errors,viewer}=await keyboardHost(t,view);
  await viewer.locator(selector).click({button:"right"});
  const menu=viewer.getByRole("menu");
  await menu.waitFor();
  assert.ok(await menu.evaluate(e=>e.contains(document.activeElement)),"menu takes focus");
  await page.keyboard.press("Escape");
  assert.equal(await menu.count(),0);
  assert.ok(await viewer.locator(".zpg-stage").evaluate(e=>e.contains(document.activeElement)),
    "focus returns inside the same stage");
  await shots(page,"keyboard-"+view);
  await page.keyboard.press("1");
  assert.equal(await viewer.getAttribute("data-view"),"pcb");
  assert.deepEqual(errors,[]);
});

test("staged ZFB browser package, offline and multi-mount cross-probing", {timeout:120000}, async t=>{
  const temp=mkdtempSync(join(tmpdir(),"viewer-browser-"));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const run=(path:string,...args:string[])=>execFileSync(process.execPath,[resolve(path),...args],{cwd:temp,stdio:"pipe"});
  const pack=join(temp,"package"), again=join(temp,"repeat");
  let site=join(temp,"site");
  run("tools/pack-viewer.mjs",pack);
  run("tools/pack-viewer.mjs",again);
  run("apps/viewer/build.mjs","--fixture","divider",site);
  assert.throws(()=>run("tools/pack-viewer.mjs",again));
  const files=["LICENSE.zfb.txt","index.html","mount.js","offline.html","viewer.css"];
  assert.deepEqual(readdirSync(pack).sort(),[...files,"assets.json","package.json"].sort());
  assert.deepEqual(readdirSync(site).sort(),[...files,"view.json"].sort());
  const read=(name:string)=>readFileSync(join(pack,name),"utf8");
  // Review the generated browser bytes, license, templates and metadata
  // before changing these Linux staging inventory digests.
  assert.equal(createHash("sha256").update(read("assets.json")).digest("hex"),
    "d9b81b67cc9a2d637ddc8ea0490e4ca8995024152e1a2e9b068b6f0ec7e167cf");
  assert.equal(createHash("sha256").update(read("package.json")).digest("hex"),
    "5818bf5c7017eed7729250990e7b7dd8b38a323f3063406bb76af95ac192ce68");
  const index=JSON.parse(read("assets.json"));
  assert.deepEqual(Object.keys(index.assets).sort(),files);
  assert.equal(JSON.parse(read("package.json")).exports["./mount"],"./mount.js");
  for (const name of readdirSync(pack)) {
    const text=read(name);
    assert.equal(text,readFileSync(join(again,name),"utf8"));
    assert.ok(!text.includes(process.cwd()));
    if (files.includes(name)) assert.deepEqual(index.assets[name],{
      bytes:Buffer.byteLength(text),sha256:createHash("sha256").update(text).digest("hex")});
  }
  for (const name of ["index.html","offline.html"]) assert.ok(read(name).includes(read("LICENSE.zfb.txt")));
  assert.equal(read("mount.js"),readFileSync(join(site,"mount.js"),"utf8"));
  assert.ok(readFileSync(join(site,"offline.html"),"utf8").includes(read("mount.js")));
  assert.doesNotMatch(read("mount.js"),/Route RC|__TAURI__|kicad_pcb|node:fs|Open JSON|exampleBoard/);
  const harness='<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/package/viewer.css">'+
    '<style>body{margin:0}#outside{color:rgb(11,22,33)}</style><button id="outside">Host</button>'+
    '<div id="a"></div><div id="b"></div><script type="module">import {mount} from "/package/mount.js";window.mount=mount</script>';
  const requests:string[]=[];
  const server=createServer((req,res)=>{
    const route=req.url==="/" ? "/index.html" : req.url!;
    requests.push(route);
    if (route==="/embed") return res.end(harness);
    const dir=route.startsWith("/package/")?pack:site, name=route.split("/").at(-1)!;
    if (![...files,"view.json"].includes(name)) {res.writeHead(404);return res.end();}
    res.setHeader("Content-Type",(name.endsWith(".js")?"text/javascript":name.endsWith(".css")?"text/css":
      name.endsWith(".json")?"application/json":"text/html")+";charset=utf-8");
    res.end(readFileSync(join(dir,name)));
  });
  await new Promise<void>(ready=>server.listen(0,"127.0.0.1",ready));
  t.after(()=>server.close());
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const base="http://127.0.0.1:"+address.port;
  const browser=await engine.launch(executablePath?{executablePath}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:"en-US",colorScheme:"dark",reducedMotion:"reduce",deviceScaleFactor:1});
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(3500);
  const data=await sample("base");
  for (const route of ["/","/offline.html"]) {
    requests.length=0;
    await page.goto(base+route);
    const host=page.locator(".zpg-viewer");
    await host.locator("svg").waitFor();
    assert.equal(await host.getAttribute("data-revision"),data.revision.manifest);
    assert.equal(requests.includes("/view.json"),route==="/");
    const select=(v:string)=>host.locator("nav [data-view='"+v+"']").click();
    assert.equal(await host.locator('[data-kind="track"]').count(),6);
    assert.equal(await host.locator('[data-kind="via"]').count(),2);
    const pad=host.locator('[data-pick="'+upper+'"]');
    const track=host.locator('[data-pick="board:front:segment:feed"] line');
    const pt=await track.evaluate(el=>{
      const line=el as SVGLineElement;
      const p=line.getPointAtLength(line.getTotalLength()/2).matrixTransform(line.getScreenCTM()!);
      return {x:p.x,y:p.y};
    });
    await page.mouse.click(pt.x,pt.y);
    assert.equal(await host.getAttribute("data-selected"),"board:front:segment:feed");
    await select("schematic");
    assert.equal(await host.locator("[data-circuit-net][aria-pressed=true]").count(),1);
    await select("pcb");
    await pad.click();
    await select("schematic");
    assert.equal(await host.locator("[data-contact][data-probed]").getAttribute("data-contact"),"pin:stage:upper:res:b");
    await select("copper");
    await host.getByText("Start path",{exact:true}).click();
    await host.locator('[data-pick="'+tap+'"]').click();
    assert.equal(await host.locator("[data-path]").count(),7);
    const circle=host.locator('[data-pick="'+tap+'"]');
    await circle.focus();
    assert.equal(await circle.locator(".zpg-ring").getAttribute("vector-effect"),"non-scaling-stroke");
    assert.equal(await circle.evaluate(e=>getComputedStyle(e).outlineStyle),"none");
    await shots(page,route==="/"?"path":"path-offline");
    assert.match(await host.innerText(),/Contacts ·/i);
    await select("3d");
    await host.locator("canvas").waitFor();
    assert.match(await host.innerText(),/missing model · proxy/);
    await shots(page,route==="/"?"scene":"scene-offline");
    await select("parts");
    await host.locator("section [data-object='stage:upper']").click();
    assert.equal(await host.getAttribute("data-selected"),"stage:upper");
    await select("checks");
    assert.match(await host.innerText(),/External tests not run/);
    await host.locator("section button").filter({hasText:"correspondence"}).click();
    assert.equal(await host.getAttribute("data-view"),"pcb");
    await select("guides");
    assert.equal(await host.locator("svg text").count(),7);
    assert.ok(await host.locator("svg").evaluate(svg=>{
      const masks=[...svg.querySelectorAll(".zpg-masks rect")];
      return masks.length===7 && [...svg.querySelectorAll("text")].every((t,i)=>{
        const a=t.getBoundingClientRect(), b=masks[i]!.getBoundingClientRect();
        return b.left<a.left && b.right>a.right && b.top<a.top && b.bottom>a.bottom;
      });
    }));
    await select("pcb");
    await pad.click();
    assert.equal(await host.getAttribute("data-revision"),data.revision.manifest);
    for (const width of [390,819,820,821,822,1440]) {
      await page.setViewportSize({width,height:900});
      const info=await host.evaluate(e=>{
        const nav=e.querySelector("nav")!, stage=e.querySelector(".zpg-stage")!, rect=e.querySelector("svg rect")!;
        const box=rect.getBoundingClientRect();
        return [e.scrollWidth<=e.clientWidth,stage.getBoundingClientRect().left===0,
          getComputedStyle(nav).gap,getComputedStyle(nav).backgroundColor,getComputedStyle(nav).paddingLeft,
          getComputedStyle(nav.querySelector("button")!).color,nav.querySelector("button")!.getBoundingClientRect().height,
          Math.abs(box.width/box.height-Number(rect.getAttribute("width"))/Number(rect.getAttribute("height")))<.001,
          e.querySelector(".zpg-list")!.scrollWidth<=e.querySelector(".zpg-list")!.clientWidth];
      });
      assert.deepEqual(info,[true,width<=820,"6px","rgb(25, 35, 46)","12px","rgb(119, 226, 196)",32,true,true]);
      await shots(page,width+(route==="/"?"-pcb":"-offline"));
      const menu=host.locator("header button").first();
      await menu.focus();
      await page.keyboard.press("Enter");
      const bounds=await host.getByRole("menu").boundingBox();
      assert.ok(bounds && bounds.x>=0 && bounds.x+bounds.width<=width);
      await shots(page,width+(route==="/"?"-menu":"-menu-offline"));
      if (width===821) {
        await page.setViewportSize({width:819,height:900});
        await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
        assert.ok(await host.getByRole("menu").isVisible());
        assert.ok(await host.getByRole("menu").evaluate(e=>e.contains(document.activeElement)));
      }
      await page.keyboard.press("Escape");
      assert.ok(await menu.evaluate(e=>e===document.activeElement));
    }
  }
  await page.goto(base+"/embed");
  await page.waitForFunction(()=>!!window.mount);
  await page.evaluate(data=>{
    window.a=window.mount(document.getElementById("a")!,{data,selected:"stage:upper",height:430,
      fullscreen:{href:"/offline.html",revision:data.revision}});
    window.b=window.mount(document.getElementById("b")!,{src:"/view.json",load:"manual",theme:"light",height:430,
      allowedViews:["schematic","parts"],interaction:{pan:false,zoom:false,select:false,path:false}});
  },data);
  const a=page.locator("#a .zpg-viewer"), b=page.locator("#b .zpg-viewer");
  await b.getByText("Load viewer").click();
  await b.locator("svg").waitFor();
  assert.equal(await b.getAttribute("data-view"),"schematic");
  assert.equal(await page.evaluate(()=>new Set([...document.querySelectorAll("[id]")].map(e=>e.id)).size===document.querySelectorAll("[id]").length),true);
  assert.equal(await page.locator("#outside").evaluate(e=>getComputedStyle(e).color),"rgb(11, 22, 33)");
  assert.equal(await b.locator("nav").evaluate(e=>getComputedStyle(e).backgroundColor),"rgb(240, 245, 248)");
  await shots(page,"two");
  await b.locator(".zpg-stage").focus();
  for (const key of ["1","c","+","ArrowLeft"]) await page.keyboard.press(key);
  assert.equal(await b.getAttribute("data-view"),"schematic");
  assert.equal(await b.locator("svg").evaluate(e=>new DOMMatrix(getComputedStyle(e).transform).isIdentity),true);
  await page.locator("#outside").focus();
  await page.keyboard.press("2");
  assert.equal(await a.getAttribute("data-view"),"pcb");
  await a.locator('[data-layer="B.Cu"]').click();
  await a.locator(".zpg-stage").focus();
  await page.keyboard.press("+");
  await page.keyboard.press("ArrowRight");
  const camera=()=>a.locator("svg").evaluate(e=>e.style.transform);
  const before=await camera();
  assert.match(before,/24px.*1.25/);
  const update=(view:unknown)=>page.evaluate(v=>window.a.update(v),view);
  const selected=()=>a.getAttribute("data-selected");
  const padY=()=>a.locator('[data-pick="'+upper+'"]').evaluate(e=>e.getBoundingClientRect().y);
  const y=await padY();
  await update(await sample("moved"));
  assert.equal(await selected(),"stage:upper");
  assert.equal(await camera(),before);
  assert.equal(await a.locator('[data-side="B.Cu"]').count(),0);
  assert.equal(await a.locator("a").isVisible(),false);
  const dy=await a.locator("svg").evaluate(e=>(e as SVGSVGElement).getScreenCTM()!.d*3);
  assert.ok(Math.abs(await padY()-y-dy)<.1);
  await a.locator("nav [data-view=checks]").click();
  await a.locator("section button").filter({hasText:"disconnected"}).first().click();
  assert.match(await a.innerText(),/Disconnected · 2 pad groups/);
  await a.getByText("Back",{exact:true}).click();
  await a.getByText("Back",{exact:true}).click();
  assert.equal(await camera(),before);
  await update(await sample("value"));
  assert.match(await a.innerText(),/33k/);
  await update({...data,revision:{...data.revision,manifest:"unknown"}});
  assert.match(await a.innerText(),/Stale snapshot/);
  assert.match(await a.innerText(),/33k/);
  await shots(page,"stale");
  await update(await sample("circuit"));
  assert.match(await a.innerText(),/Circuit only/);
  await a.locator("nav [data-view=parts]").click();
  await a.locator("section [data-object='stage:upper']").click();
  assert.equal(await selected(),"stage:upper");
  await a.locator("svg").waitFor();
  await update(await sample("long"));
  await page.setViewportSize({width:390,height:900});
  assert.ok(await a.evaluate(e=>e.scrollWidth<=e.clientWidth));
  await a.locator('select[aria-label="Sheet"]').selectOption("input");
  assert.ok(await a.locator(".zpg-stage").evaluate(e=>e.clientHeight>=120));
  assert.ok(await a.locator("nav").evaluate(e=>e.clientHeight>=32));
  assert.equal(await a.locator('select[aria-label="Sheet"]').evaluate(e=>e.getBoundingClientRect().height),32);
  await shots(page,"long");
  for (const height of [539,540,541]) {
    await a.evaluate((e,h)=>{e.style.height=h+"px";},height);
    assert.ok(await a.evaluate(e=>e.scrollWidth<=e.clientWidth && e.querySelector(".zpg-stage")!.clientHeight>=100));
  }
  await a.locator("header button").first().click();
  await a.getByRole("menuitem",{name:"Parts"}).click();
  assert.equal(await a.getAttribute("data-view"),"parts");
  await update(await sample("linked"));
  await a.locator("nav [data-view=pcb]").click();
  assert.match(await a.innerText(),/Choose an available board/);
  const board=a.locator('select[aria-label="Board"]');
  await board.selectOption("instance:panel");
  await a.locator('[data-pick="pad:front:front:upper:chip:2"]').click();
  await a.getByText(/Go to core:out/).click();
  assert.equal(await board.inputValue(),"instance:base");
  assert.equal(await selected(),"pin:core:tap:point:tip");
  await a.getByText("Back",{exact:true}).click();
  assert.equal(await board.inputValue(),"instance:panel");
  assert.equal(await selected(),"pad:front:front:upper:chip:2");
  await update(await sample("repeated"));
  await board.selectOption("instance:spare");
  assert.equal(await selected(),"");
  assert.equal(await b.getAttribute("data-selected"),"");
  await page.evaluate(()=>{window.a.dispose();window.b.dispose();});
  await page.evaluate(data=>{
    window.a=window.mount(document.getElementById("a")!,{data,load:"visible",board:"unknown",theme:"auto"});
    window.b=window.mount(document.getElementById("b")!,{data,view:"pcb",allowedViews:["parts"]});
  },data);
  await a.getByText("Choose an available board instance or design.").waitFor();
  assert.equal(await a.getAttribute("data-scope"),"");
  assert.match(await b.innerText(),/restricted view/);
  await b.locator(".zpg-stage").focus();
  await page.keyboard.press("c");
  assert.equal(await b.locator("svg").count(),0);
  await page.evaluate(()=>{window.a.dispose();window.b.dispose();});
  await races(page,data);
  const reset=async(view: "pcb"|"copper"|"schematic"|"guides",input=data)=>{
    await page.goto(base+"/embed");
    await page.waitForFunction(()=>!!window.mount);
    await page.evaluate(({view,input})=>{
      const form=document.createElement("form"), root=document.getElementById("a")!;
      form.onsubmit=e=>{e.preventDefault();form.dataset.submitted=String(Number(form.dataset.submitted ?? 0)+1);};
      root.before(form);
      form.append(root);
      window.a=window.mount(root,{data:input,view,height:850});
    },{view,input});
  };
  await t.test("reused trace identity expires selection, path start and history",async()=>{
    const swapped=await sample("swapped");
    for (const keepEnd of [false,true]) {
      await reset("copper");
      const feed=a.locator('[data-pick="board:front:segment:feed"]');
      await feed.press("Enter");
      await a.getByText("Start path").click();
      if (keepEnd) await a.locator('[data-pick="pad:front:stage:input:probe:1"]').click();
      assert.ok(await a.locator("[data-path]").count());
      await update(swapped);
      assert.equal(await a.getAttribute("data-revision"),swapped.revision.manifest);
      assert.equal(await selected(),keepEnd?"pad:front:stage:input:probe:1":"");
      assert.match(await a.locator("output").innerText(),/removed or reassigned/i);
      assert.equal(await a.locator("[data-path]").count(),0);
      await feed.press("Enter");
      assert.equal(await a.getByText("Start path").count(),1);
      await a.getByText("Back",{exact:true}).click();
      if (keepEnd) await a.getByText("Back",{exact:true}).click();
      assert.equal(await selected(),"");
    }
  });
  await t.test("inactive scopes expire only on removal or design reassignment",async()=>{
    await reset("pcb",await sample("repeated"));
    await board.selectOption("instance:spare");
    await a.locator('[data-layer="B.Cu"]').click();
    await a.locator(".zpg-stage").press("+");
    assert.match(await camera(),/1.25/);
    await board.selectOption("instance:panel");
    await a.locator(".zpg-stage").press("ArrowRight");
    await update(await sample("reassigned"));
    assert.match(await camera(),/24px/);
    await board.selectOption("instance:spare");
    assert.ok(await a.locator('[data-pick^="pad:core:"]').count());
    assert.ok(await a.locator("svg").evaluate(e=>new DOMMatrix(getComputedStyle(e).transform).isIdentity));
    assert.ok(await a.locator('[data-side="B.Cu"]').count());
    await a.getByText("Back",{exact:true}).click();
    assert.match(await camera(),/24px/);
    await a.getByText("Back",{exact:true}).click();
    assert.equal(await board.inputValue(),"");
  });
  await t.test("load diagnostics never repeat response bytes or exception text",async()=>{
    await reset("pcb");
    await page.evaluate(async data=>{
      window.a.dispose();
      const root=document.getElementById("a")!;
      window.a=window.mount(root,{src:"view.json",load:"manual"});
      const fetch=window.fetch;
      try {
        const payload="synthetic-sentinel".repeat(200);
        window.fetch=async()=>new Response(payload);
        await window.a.load();
        root.dataset.failure=root.innerText;
        window.a.update(data);
        await window.a.load();
        root.dataset.stale=root.querySelector("output")!.textContent;
        window.fetch=async()=>{throw Error(payload);};
        await window.a.load();
      } finally {window.fetch=fetch;}
    },data);
    const messages=await page.locator("#a").evaluate(e=>[e.dataset.failure!,e.dataset.stale!,e.querySelector("output")!.textContent]);
    assert.ok(messages.every(m=>m.length<100 && !m.includes("sentinel")));
    assert.match(messages[0]!,/Unavailable/);
    assert.match(messages[1]!,/Stale/);
    assert.equal(await a.getAttribute("data-revision"),data.revision.manifest);
    await page.evaluate(()=>window.a.load());
    assert.doesNotMatch(await a.innerText(),/Stale/);
  });
  await t.test("pin search consumes Enter inside host form",async()=>{
    await reset("pcb");
    const search=a.locator("input");
    await search.fill("R1.2");
    await search.press("Enter");
    assert.equal(await selected(),"pin:stage:upper:res:b");
    assert.equal(await page.locator("form").getAttribute("data-submitted"),null);
  });
  await t.test("three-page schematic navigation never submits its host form",async()=>{
    await reset("schematic",await sample("pages"));
    const form=page.locator("form");
    const picker=a.getByRole("combobox",{name:"Schematic page",exact:true});
    assert.equal(await picker.locator("option").count(),3);
    const submissions:string[]=[];
    for (const [direction,start] of [["Next","0"],["Previous","2"]] as const) {
      const button=a.getByRole("button",{name:direction+" schematic page"});
      for (const action of ["click","Enter","Space"]) {
        await picker.selectOption(start);
        if (action==="click") await shots(page,"page-"+start);
        const before=await form.getAttribute("data-submitted");
        if (action==="click") await button.click();
        else await button.press(action);
        assert.equal(await picker.inputValue(),"1");
        if (await form.getAttribute("data-submitted")!==before) submissions.push(direction+" "+action);
      }
    }
    assert.deepEqual(submissions,[]);
    assert.equal(await a.locator('button:not([type="button"])').count(),0);
    // The viewer must leave submission by the host itself intact.
    await form.evaluate(f=>(f as HTMLFormElement).requestSubmit());
    assert.equal(await form.getAttribute("data-submitted"),"1");
  });
  for (const view of ["schematic","guides"] as const) await t.test(view+" context menu returns keyboard focus",async()=>{
    await reset(view);
    const target=a.locator(view==="guides"?"text[data-pick]":"[data-contact] circle").first();
    await target.click({button:"right"});
    await a.getByRole("menuitem").first().waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await a.locator(".zpg-stage").evaluate(e=>e.contains(document.activeElement)));
    await page.keyboard.press("1");
    assert.equal(await a.getAttribute("data-view"),"pcb");
  });
  await t.test("long guide labels avoid other labels, terminals and wires",async()=>{
    await reset("guides",await sample("references"));
    for (const width of [390,819,820,821,822,1440]) {
      await page.setViewportSize({width,height:900});
      const svg=a.locator("svg");
      assert.equal(await svg.locator("text").count(),7);
      assert.equal(await svg.locator("text").filter({hasText:/^R(12345|98765)\.[12]$/}).count(),4);
      await shots(page,"references-"+width);
      assert.ok(await svg.evaluate(e=>{
        const frame=e.getBoundingClientRect();
        const boxes=[...e.querySelectorAll<SVGRectElement>(".zpg-masks rect")].map(n=>n.getBoundingClientRect());
        const pads=[...e.querySelectorAll("circle")].map(n=>n.getBoundingClientRect());
        for (const line of e.querySelectorAll("polyline")) {
          const matrix=line.getScreenCTM()!;
          for (let d=0;d<=line.getTotalLength();d++) {
            const p=line.getPointAtLength(d).matrixTransform(matrix);
            if (boxes.some(b=>p.x>=b.left && p.x<=b.right && p.y>=b.top && p.y<=b.bottom)) return false;
          }
        }
        return boxes.length===7 && boxes.every((b,i)=>b.width>0 && b.left>=frame.left && b.right<=frame.right &&
          b.top>=frame.top && b.bottom<=frame.bottom && [...pads,...boxes.slice(i+1)].every(c=>
            c.right<b.left || c.left>b.right || c.bottom<b.top || c.top>b.bottom));
      }),"guide collision at "+width);
    }
    await a.locator("text").filter({hasText:"R12345.2"}).click();
    assert.equal(await selected(),upper);
  });
  await t.test("located assembly depth, pixel hits and occurrence isolation",()=>assemblyBrowser(page,base+"/embed",shots));
  await t.test("Tab reveals the entire Start path button on a disconnected board",async focus=>{
    const {manifestBytes,resources}=twoBoard();
    const file="boards/front/board.json";
    const layout=JSON.parse(new TextDecoder().decode(resources.get(file)!));
    layout.vias=layout.vias.filter((via:{id:string})=>via.id!=="up");
    resources.set(file,encode(layout));
    const {stageProject}=await import(resolve("tools/pack-viewer.mjs"));
    site=join(temp,"disconnected");
    stageProject(pack,site,toView(await compileProject(await readProject(manifestBytes,resources))));
    const fine=await browser.newPage({viewport:{width:821,height:900},locale:"ja",reducedMotion:"reduce"});
    try {
      await fine.goto(base+"/");
      assert.ok(await fine.evaluate(()=>matchMedia("(pointer: fine)").matches));
      await fine.getByLabel("Board",{exact:true}).selectOption("instance:panel");
      await fine.locator('[data-pick="pad:front:front:upper:chip:2"]').click();
      await fine.getByRole("button",{name:"Copper",exact:true}).click();
      await fine.getByText("Disconnected · 2 pad groups",{exact:true}).scrollIntoViewIfNeeded();
      await fine.getByRole("button",{name:"board:front:segment:west",exact:true}).focus();
      await fine.keyboard.press("Tab");
      const start=fine.getByRole("button",{name:"Start path",exact:true});
      const bounds=await start.evaluate(el=>{
        const r=el.getBoundingClientRect(), frame=el.parentElement!.getBoundingClientRect();
        return {focused:el===document.activeElement,top:r.top-frame.top,bottom:frame.bottom-r.bottom,
          left:r.left-frame.left,right:frame.right-r.right};
      });
      assert.ok(bounds.focused && bounds.top>=0 && bounds.bottom>=0 &&
        bounds.left>=0 && bounds.right>=0,JSON.stringify(bounds));
      await fine.keyboard.press("Enter");
      await fine.getByRole("button",{name:"Clear path",exact:true}).waitFor();
      await fine.keyboard.press("Escape");
      assert.equal(await fine.locator(".zpg-viewer").getAttribute("data-selected"),"");
      await focus.test("fine Inspector keeps path and contact actions visible after scrolling",
        ()=>fineInspector(fine,base+"/"));
    } finally { await fine.close(); }
  });
  await t.test("touch controls and continuity actions fit the compact and wide Inspector",async()=>{
    const touch=await browser.newPage({viewport:{width:360,height:800},locale:"ja",hasTouch:true,reducedMotion:"reduce"});
    try {
      site=join(temp,"touch");
      const {stageProject}=await import(resolve("tools/pack-viewer.mjs"));
      stageProject(pack,site,await stackSample());
      await touchInspector(touch,base+"/");
    } finally { await touch.close(); }
  });
  await t.test("occurrence toggles stay visible in the compact Inspector",async()=>{
    const data=await stackSample(true);
    const {stageProject}=await import(resolve("tools/pack-viewer.mjs"));
    site=join(temp,"stack");
    stageProject(pack,site,data);
    await occurrenceFocus(page,base,data);
  });
  assert.deepEqual(errors,[]);
});

async function races(page:Page,data:ProjectView) {
  const result=await page.evaluate(async data=>{
    const original=window.fetch;
    let aborted=0, unsubscribed=0;
    const pending:{resolve:(r:Response)=>void;reject:(e:Error)=>void}[]=[];
    window.fetch=(_url,options)=>{
      options!.signal!.addEventListener("abort",()=>aborted++);
      return new Promise<Response>((resolve,reject)=>pending.push({resolve,reject}));
    };
    const root=document.getElementById("a")!;
    const controller=window.mount(root,{src:"view.json",subscribe:notify=>{
      window.notify=notify;
      return ()=>unsubscribed++;
    }});
    const wait=()=>new Promise<void>(resolve=>setTimeout(resolve,10));
    controller.update(data);
    pending[0]!.reject(Error("late failure"));
    await wait();
    const clean=!root.innerText.includes("failure");
    window.notify({...data.revision,sequence:9});
    pending[1]!.resolve(Response.json(data));
    await wait();
    const mismatch=root.innerText.includes("Revision mismatch");
    const reload=controller.load();
    pending[2]!.resolve(Response.json(data));
    await reload;
    const retryMismatch=root.innerText.includes("Revision mismatch");
    const late=controller.load();
    controller.update(data);
    pending[3]!.resolve(Response.json({version:99}));
    await late;
    const ignored=!root.innerText.includes("Stale");
    const disposed=controller.load();
    controller.dispose();
    controller.dispose();
    pending[4]!.reject(Error("disposed failure"));
    await disposed;
    window.notify(data.revision);
    window.fetch=original;
    return {clean,mismatch,retryMismatch,ignored,aborted,unsubscribed,requests:pending.length,empty:!root.children.length};
  },data);
  assert.deepEqual(result,{clean:true,mismatch:true,retryMismatch:true,ignored:true,aborted:3,unsubscribed:1,requests:5,empty:true});
}

// Compose the real desktop frontend in isolation. No native process or files.
test("desktop composition installs its picker on the manual viewer",async t=>{
  const root=mkdtempSync(join(tmpdir(),"viewer-shell-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const desktop=join(root,"apps/desktop");
  mkdirSync(desktop,{recursive:true});
  for (const name of ["apps/viewer","packages","node_modules"])
    symlinkSync(resolve(name),join(root,name),"dir");
  for (const name of ["build.mjs","install.ts","bridge.ts"])
    cpSync("apps/desktop/"+name,join(desktop,name));
  execFileSync(process.execPath,[join(desktop,"build.mjs")],{cwd:root});
  const browser=await engine.launch(executablePath?{executablePath}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(text=>{
    Object.assign(window,{__TAURI__:{core:{
      Channel:class {},
      invoke:async(name:string)=>({pick_project:1,read_project:[3,text],generation:3})[name],
    }}});
  },example.replace("Beacon · LED interface","Synthetic folder"));
  await page.route("**/*",route=>{
    const path=new URL(route.request().url()).pathname;
    if (path!=="/" && !path.startsWith("/assets/")) return route.abort();
    return route.fulfill({path:join(desktop,"dist",path==="/"?"index.html":path)});
  });
  await page.goto("http://localhost/");
  await page.getByText("Open folder",{exact:true}).click();
  await page.locator("#title").filter({hasText:"Synthetic folder"}).waitFor();
  assert.match(await page.locator("footer").innerText(),/Watch · Read only/);
});

test("PCB references follow the board and leave copper interactive",async t=>{
  const {page,viewer,errors}=await keyboardHost(t,"pcb");
  const {separateBoards}=await import("../project/dogfood-examples.ts");
  const {example}=await import("../board-generator/examples.ts");
  const input=divider(), {circuit,layout}=example("parallel");
  const source=JSON.parse(new TextDecoder().decode(circuit));
  source.project="divider";
  source.components.push({...source.components[0],id:"extra",ref:"R12345"});
  source.nets.forEach((n:{terminals:{component:string;pin:string}[]})=>
    n.terminals.push({...n.terminals[0]!,component:"extra"}));
  input.resources.set("circuits/divider.json",encode(source));
  input.resources.set("boards/front/board.json",encode({...layout,
    placements:[...layout.placements,{component:"extra",at:["76","90"],clockwise:90}]}));
  const ids=["in","out","hit","own"];
  const compile=async({manifestBytes,resources}:typeof input)=>toView(await compileProject(await readProject(manifestBytes,resources)));
  const small=await compile(input), four=await compile(separateBoards(ids));
  const labels=viewer.locator("svg text[data-ref]:visible"),toggle=viewer.getByRole("button",{name:"Refs"});
  for (const width of [390,1440]) for (const theme of ["light","dark"] as const) for (const data of [small,four]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(({data,theme})=>{
      window.a.dispose();
      window.a=window.mount(document.getElementById("a")!,{data,theme,view:"pcb",board:"board:"+data.boards[0]!.id,height:850});
    },{data,theme});
    await toggle.waitFor();
    for (const board of data===small?["front"]:ids) {
      if (data===four) await viewer.getByLabel("Board",{exact:true}).selectOption("board:"+board);
      const expected=data.parts.filter(p=>p.board===board).map(p=>p.id+"="+p.ref).sort();
      assert.deepEqual(await labels.evaluateAll(rows=>rows.map(r=>r.getAttribute("data-ref")+"="+r.textContent).sort()),expected);
      assert.ok(await labels.evaluateAll(rows=>rows.every((r,i)=>{
        const b=r.getBoundingClientRect(),s=r.closest("svg")!.getBoundingClientRect();
        const clear=(o:Element)=>{
          const a=o.getBoundingClientRect();
          return a.left>=b.right || a.right<=b.left || a.top>=b.bottom || a.bottom<=b.top;
        };
        return [...r.closest("svg")!.querySelectorAll("[data-kind]")].every(clear) &&
          getComputedStyle(r).pointerEvents==="none" && b.height>=11 && b.width>0 &&
          b.left>=s.left && b.right<=s.right && b.top>=s.top && b.bottom<=s.bottom &&
          rows.slice(i+1).every(clear);
      })));
    }
    assert.ok(await viewer.evaluate(v=>v.scrollWidth<=v.clientWidth));
    const name="refs-"+width+"-"+theme+"-"+(data===small?"small":"four");
    await shots(page,name);
    await toggle.click();
    assert.equal(await labels.count(),0);
    await shots(page,name+"-off");
    await toggle.press("Space");
    assert.equal(await toggle.getAttribute("aria-pressed"),"true");
    const pad=viewer.locator("[data-kind=pad]").first();
    await pad.click();
    assert.equal(await viewer.getAttribute("data-selected"),await pad.getAttribute("data-pick"));
    await pad.focus();
    await pad.locator(".zpg-ring").waitFor();
    for (let i=0;i<7;i++) await viewer.getByTitle("Zoom in").click();
    assert.equal(await labels.count(),data===small?3:5);
  }
  // Exercise the renderer alone. The current view reader requires a model per part.
  assert.equal(await page.evaluate(async data=>{
    const root="/packages/viewer/";
    const {pcb}=await import(root+"render.ts"), {probe}=await import(root+"probe.ts");
    const panel=pcb(data,{...data.boards[0],models:[]},probe(data,""),new Set(),[]);
    return panel.total>0 || !!panel.drawing.querySelector("text");
  },small),false);
  assert.deepEqual(errors,[]);
});

test("crowded PCB references use the free space and count what stays hidden",async t=>{
  const {page,viewer,errors}=await keyboardHost(t,"pcb");
  const {changed}=await import("../project/dogfood-examples.ts");
  // Seven close rows of test points, all on one net.
  const spots=Array.from({length:21},(_,i)=>({id:"p"+i,x:3+i%3*7,y:4+Math.floor(i/3)*2.6}));
  const input=changed(d=>{
    const point=d.circuit.components.find(c=>c.id==="tap")!;
    d.circuit.components=spots.map((s,i)=>({...point,id:s.id,ref:"TP"+(i+1)}));
    d.circuit.nets=[{...d.circuit.nets[0]!,terminals:spots.map(s=>({component:s.id,pin:"tip"}))}];
    const net=d.circuit.nets[0]!.id, at=(x:number,y:number)=>[String(x),y.toFixed(1)];
    const track=(id:string,start:string[],end:string[])=>({id,net,layer:"F.Cu",start,end,width:"0.3"});
    d.layout.outline={start:["0","0"],end:["20","23"]};
    d.layout.placements=spots.map(s=>({component:s.id,at:at(s.x,s.y),clockwise:0}));
    d.layout.vias=[];
    d.layout.segments=spots.flatMap((s,i)=>[...(i%3<2?[track("h"+i,at(s.x,s.y),at(s.x+7,s.y))]:[]),
      ...(i%3===0&&i<18?[track("v"+i,at(s.x,s.y),at(s.x,s.y+2.6))]:[])]);
    d.circuit.constraints=[];
    d.manifest.sheets=[];
  });
  const data=toView(await compileProject(await readProject(input.manifestBytes,input.resources)));
  const labels=viewer.locator("svg text[data-ref]:visible"), toggle=viewer.getByRole("button",{name:"Refs",exact:true});
  const note=viewer.locator(".zpg-stage>small"), stage=viewer.locator(".zpg-stage");
  for (const width of [1440,390,340]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(data=>{
      window.a.dispose();
      window.a=window.mount(document.getElementById("a")!,{data,view:"pcb",height:850});
    },data);
    await toggle.waitFor();
    const shown=await labels.count();
    if (width===1440) assert.equal(shown,spots.length);
    else {
      assert.ok(shown>0 && shown<spots.length);
      const text=`${spots.length-shown} of ${spots.length} refs hidden`;
      assert.equal(await note.innerText(),text);
      assert.ok(await viewer.evaluate(v=>v.scrollWidth<=v.clientWidth));
      const sizes=()=>stage.evaluate(s=>[s,s.querySelector(":scope>svg")!].map(e=>[e.clientWidth,e.clientHeight]));
      const size=await sizes();
      await toggle.click();
      assert.equal(await note.count(),0);
      // The note must not move the drawing, or both would change forever.
      assert.deepEqual(await sizes(),size);
      await toggle.press("Space");
      assert.equal(await note.innerText(),text);
      assert.deepEqual(await sizes(),size);
      assert.ok(await toggle.evaluate(e=>e===document.activeElement));
    }
    assert.ok(await labels.evaluateAll(rows=>rows.every((r,i)=>{
      const b=r.getBoundingClientRect();
      return [...r.closest("svg")!.querySelectorAll("[data-kind]"),...rows.slice(i+1)].every(o=>{
        const a=o.getBoundingClientRect();
        return a.left>=b.right || a.right<=b.left || a.top>=b.bottom || a.bottom<=b.top;
      });
    })));
    for (let i=0;i<7;i++) await viewer.getByTitle("Zoom in").click();
    assert.equal(await labels.count(),spots.length);
    assert.equal(await note.isVisible(),false);
  }
  assert.deepEqual(errors,[]);
});
