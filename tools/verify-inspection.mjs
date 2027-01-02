// Node 24, Chromium. Optional --baseline <trusted pack> and --shots <new directory>.
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {parseArgs} from "node:util";
import {createHash} from "node:crypto";

import {chromium} from "playwright-core";
import {stagePage} from "../packages/pcb-stage/index.mjs";
import {probePair} from "../packages/project/inspection-example.ts";
import {inspectProject} from "../packages/project/inspection.ts";
import {twoBoard} from "../packages/project/examples.ts";
import {readProject,compileProject,toView} from "../packages/project/index.ts";
import {packViewer,stagePortable} from "./pack-viewer.mjs";

const {values:{baseline,shots}}=parseArgs({options:{baseline:{type:"string"},shots:{type:"string"}}});
if (shots) mkdirSync(shots);
const p=await probePair(), pair=await inspectProject(p.manifestBytes,p.resources);
const legacy=twoBoard(), old=toView(await compileProject(await readProject(legacy.manifestBytes,legacy.resources)));
const pin=pair.boards[0].parts.flatMap(part=>part.pins).find(pin=>pin.pads.length===2);
assert.ok(pin);
const root=mkdtempSync(join(tmpdir(),"inspection-"));
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const results=[];
let browser;
try {
  const pack=packViewer(join(root,"pack"));
  const cases=[...(baseline?[["before",baseline,old]]:[]),["after",pack,old],["probe",pack,pair]];
  for (const [key,dir,data] of cases) {
    const folder=join(root,key);
    const options={board:data===pair?"instance:slot0":"instance:panel",theme:"auto",view:"pcb"};
    await stagePortable(dir,folder,data,options);
    const write=(name,text)=>writeFileSync(join(folder,name+".html"),text);
    for (const load of ["manual","eager"]) write(load,stagePage({...options,load,src:"./view.json",expected:data.revision}));
    write("dual",'<!doctype html><style>body{margin:0}iframe{width:100%;height:100vh;border:0;display:block}</style>'+
      '<iframe title="First" src="manual.html"></iframe><iframe title="Second" src="eager.html"></iframe>');
    console.log(key,"assets",digest(readFileSync(join(dir,"assets.json"))),"revision",data.revision.manifest);
  }
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
  console.log(browser.version());
  for (const theme of ["light","dark"]) {
    const page=await browser.newPage({locale:"en-US",colorScheme:theme,reducedMotion:"reduce"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    let offline=false;
    await page.route("**/*",route=>{
      const url=new URL(route.request().url());
      if (offline && !url.pathname.endsWith("/offline.html")) {errors.push("Offline subrequest");return route.abort();}
      if (url.origin!=="https://localhost" || !/^\/(before|after|probe)\/[a-z]+\.(html|js|css|json)$/.test(url.pathname)) return route.abort();
      return route.fulfill({path:join(root,url.pathname)});
    });
    for (const width of [390,539,540,541,820,821,1440]) {
      await page.setViewportSize({width,height:width===1440?900:844});
      for (const route of ["index","offline","dual"]) {
        let previous;
        for (const [key,,data] of cases) {
          const name=[theme,width,route,key].join("-");
          const dual=route==="dual";
          offline=route==="offline";
          await page.goto("https://localhost/"+key+"/"+route+".html");
          const frame=dual?page.frames()[1]:page.mainFrame();
          const host=frame.locator(".zpg-viewer");
          const svg=host.locator("svg").first();
          const other=dual?page.frames()[2].locator(".zpg-viewer"):null;
          if (dual) {
            assert.equal(await host.locator("svg").count(),0);
            await other.locator("svg").first().waitFor();
            await host.getByText("Load viewer").click();
          }
          await svg.waitFor();
          assert.equal(await host.getAttribute("data-revision"),data.revision.manifest,name);
          const metrics=await host.evaluate(el=>{
            const stage=el.querySelector(".zpg-stage");
            const css=getComputedStyle(el);
            const rect=node=>["x","y","width","height"].map(k=>node.getBoundingClientRect()[k]);
            return {width:el.clientWidth,overflow:Math.max(el.scrollWidth-el.clientWidth,
              document.documentElement.scrollWidth-innerWidth),bg:css.backgroundColor,font:css.fontFamily,
              stage:rect(stage),header:rect(el.querySelector("header")),nav:rect(el.querySelector("nav")),
              footer:rect(el.querySelector("footer"))};
          });
          assert.equal(metrics.overflow,0,name);
          assert.equal(metrics.width,width,name);
          assert.ok(metrics.stage[2]>100 && metrics.stage[3]>100,name);
          assert.equal(metrics.bg,theme==="light"?"rgb(255, 255, 255)":"rgb(13, 22, 32)",name);
          const capture=async suffix=>{
            const bytes=await page.screenshot({animations:"disabled",fullPage:dual});
            if (shots) writeFileSync(join(shots,name+suffix+".png"),bytes);
            return digest(bytes);
          };
          const image=await capture("");
          results.push({name,metrics,image});
          if (key==="before") previous={metrics,image};
          if (key==="after" && previous) assert.deepEqual({metrics,image},previous,name);
          if (key!=="probe") continue;
          assert.equal(await host.locator("[data-silk]").count(),2);
          const details=host.locator("aside[aria-label=Inspector]");
          const checkInspector=async()=>assert.equal(await details.evaluate(el=>{
            if (el.scrollWidth>el.clientWidth) return "Horizontal overflow";
            const bounds=el.getBoundingClientRect();
            for (const item of el.children) {
              if (!item.getClientRects().length) continue;
              const r=item.getBoundingClientRect();
              if (r.left<bounds.left-1 || r.right>bounds.right+1 || r.bottom>bounds.bottom+1 ||
                r.top<bounds.top-1 || item.scrollWidth>item.clientWidth+1) return item.tagName+" clipped";
            }
            return "OK";
          }),"OK",name);
          await checkInspector();
          const stage=host.locator(".zpg-stage");
          await stage.focus();
          const initial=await svg.getAttribute("viewBox");
          await page.keyboard.press("Equal");
          const zoomed=await svg.getAttribute("viewBox");
          assert.notEqual(initial,zoomed);
          await page.keyboard.press("ArrowRight");
          assert.notEqual(zoomed,await svg.getAttribute("viewBox"));
          await page.keyboard.press("0");
          assert.equal(await svg.getAttribute("viewBox"),initial);
          const search=host.locator("input");
          await search.fill(pin.id);
          await search.press("Enter");
          assert.equal(await host.getAttribute("data-selected"),pin.id);
          for (const id of pin.pads) assert.equal(await details.locator('[data-object="'+id+'"]').count(),1);
          await details.locator('[data-object="'+pin.net+'"]').click();
          assert.equal(await host.getAttribute("data-selected"),pin.net);
          if (dual) {
            assert.equal(await other.getAttribute("data-selected"),"");
            assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector("iframe")),true);
          }
          await checkInspector();
          assert.equal(await details.locator("small").evaluate(el=>getComputedStyle(el).display),"block");
          if (route==="index") await capture("-net");
          const clear=details.getByText("Clear selection");
          await clear.focus();
          await page.keyboard.press("Tab");
          assert.ok(await details.locator("button[data-object]:focus").count());
          await checkInspector();
          await host.locator("button[data-view='3d']").click();
          assert.match(await host.locator("output").innerText(),/Anchor proxies/);
          assert.equal(await host.locator("svg [data-scope]").count(),2);
          if (route==="index") await capture("-3d");
          await host.locator("button[data-view=pcb]").click();
          await clear.click();
          assert.equal(await host.getAttribute("data-selected"),"");
          await host.locator("select[aria-label=Board]").selectOption("instance:slot1");
          assert.equal(await host.getAttribute("data-selected"),"");
          assert.equal(await host.locator("[data-silk]").count(),0);
          assert.match(await host.locator("output").innerText(),/board-only/);
          if (dual) {
            await frame.evaluate(async data=>{
              const handle=document.getElementById("viewer").viewer;
              for (const invalid of [null,{}, {...data,hash:"0".repeat(64)}]) {
                await handle.update(invalid);
                if (!document.querySelector("output").innerText.includes("Stale snapshot")) throw Error("Invalid accepted");
              }
              await handle.load();
            },pair);
            assert.match(await host.locator("output").innerText(),/Snapshot/);
            const bad=await frame.evaluate(async data=>{
              const {mount}=await import("./mount.js");
              const el=document.createElement("div");
              document.body.append(el);
              const a=mount(el,{data,load:"manual",expected:{...data.revision,sequence:42}});
              await a.load();
              const message=el.innerText;
              a.dispose();
              document.getElementById("viewer").viewer.dispose();
              return message;
            },pair);
            assert.match(bad,/Revision mismatch/);
            assert.equal(await host.count(),0);
            assert.equal(await other.count(),1);
          }
          assert.deepEqual(errors,[]);
          console.log(name,"OK");
        }
      }
    }
    await page.close();
  }
  if (shots) writeFileSync(join(shots,"results.json"),JSON.stringify(results,null,2));
  console.log(results.length,"cases passed");
} finally {
  await browser?.close();
  rmSync(root,{recursive:true,force:true});
}
