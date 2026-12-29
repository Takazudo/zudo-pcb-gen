import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, webkit, type Page } from "playwright-core";
import { divider, twoBoard } from "../project/examples.ts";
import { compileProject, readProject, toView, type ViewV1 } from "../project/index.ts";
import { encode } from "../project/check.ts";
import type { mount } from "./mount.ts";

type Handle=ReturnType<typeof mount>;
declare global {
  interface Window { mount:typeof mount; a:Handle; b:Handle; notify:(r:ViewV1["revision"])=>void; }
}
const upper="pad:front:stage:upper:chip:2", tap="pad:front:stage:tap:probe:1";
async function sample(change:string) {
  const multi=change==="repeated" || change==="linked";
  const {manifestBytes,resources}=(multi?twoBoard:divider)();
  const decode=(bytes:Uint8Array)=>JSON.parse(new TextDecoder().decode(bytes));
  const manifest=decode(manifestBytes);
  const file=change==="repeated"?"assembly.json":change==="moved"?"boards/front/board.json":"circuits/divider.json";
  const obj=decode(resources.get(file)!);
  if (change==="repeated") obj.instances.push({id:"spare",design:"front"});
  if (change==="moved") obj.placements.find((p:{component:string})=>p.component==="upper").at[1]="74";
  if (change==="value") obj.components.find((c:{id:string})=>c.id==="upper").value="33k";
  if (change==="circuit") {manifest.boards=[];delete manifest.blocks[0].board;}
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

test("staged ZFB browser package, offline and multi-mount cross-probing", {timeout:120000}, async t=>{
  const temp=mkdtempSync(join(tmpdir(),"viewer-browser-"));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const run=(path:string,...args:string[])=>execFileSync(process.execPath,[resolve(path),...args],{cwd:temp,stdio:"pipe"});
  const pack=join(temp,"package"), again=join(temp,"repeat"), site=join(temp,"site");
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
    "e03fefe4fc2f1d39f4d325b908527bc70ef91823ccfea4d357af40383172ac7a");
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
  assert.deepEqual(errors,[]);
});

async function races(page:Page,data:ViewV1) {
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
    const recovered=!root.innerText.includes("Stale");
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
    return {clean,mismatch,recovered,ignored,aborted,unsubscribed,requests:pending.length,empty:!root.children.length};
  },data);
  assert.deepEqual(result,{clean:true,mismatch:true,recovered:true,ignored:true,aborted:3,unsubscribed:1,requests:5,empty:true});
}
