import { verifyViewerAssets } from "./assets.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { example } from "../../apps/viewer/src/demo.ts";

test("production SPA and self-contained offline document", { timeout: 90000 }, async () => {
  execFileSync(process.execPath,["apps/viewer/build.mjs"],{stdio:"inherit"});
  verifyViewerAssets();
  const browser = await chromium.launch(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {});
  const errors: string[] = [];
  console.log(browser.version());
  try {
    for (const offline of [false,true]) for (const width of [390,820,821,1440]) {
      const page = await browser.newPage({viewport:{width,height:900},locale:"en-US",
        colorScheme:"dark",reducedMotion:"reduce",deviceScaleFactor:1,serviceWorkers:"block"});
      page.setDefaultTimeout(4000);
      page.on("pageerror",e => errors.push(e.message));
      page.on("console",m => { if(m.type()==="error") errors.push(m.text()); });
      const entry = offline ? "offline.html" : "index.html";
      const origin = "http://localhost";
      await page.route("**/*",route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || (url.pathname !== "/" &&
          (offline || !/^\/assets\/(styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js)$/.test(url.pathname)))) {
          errors.push("Unexpected request");
          return route.abort();
        }
        const path = url.pathname === "/" ? "/"+entry : url.pathname;
        return route.fulfill({body:readFileSync("apps/viewer/dist"+path),contentType:
          path.endsWith("css")?"text/css":path.endsWith("js")?"text/javascript":"text/html"});
      });
      await page.goto(origin+"/");
      const loc = (selector:string) => page.locator(selector);
      const button = (name:string) => page.getByRole("button",{name,exact:true}).first();
      const press = (key:string) => page.keyboard.press(key);
      await loc("#stage svg").waitFor();
      const shot = async (name:string) => {
        if(process.env.VIEWER_SHOTS) await page.screenshot({path:"test-results/"+entry+width+name+".png"});
      };
      assert.equal(await loc("nav").evaluate(e=>getComputedStyle(e).gap),"6px");
      assert.equal(await button("Board").evaluate(e=>e.getBoundingClientRect().height),32);
      assert.equal(await loc("#stage").evaluate(e=>e.getBoundingClientRect().left===0),width<=820);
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
      await press("Escape");
      await button("3D").click();
      await page.getByText(/3D unavailable/).waitFor();
      await button("Checks").click();
      await page.getByText(/have not run/).waitFor();
      await button("Board").click();
      const upload = (text:string) => loc("#file").setInputFiles({name:"drawing.json",mimeType:"application/json",buffer:Buffer.from(text)});
      await upload("{");
      await loc("output").filter({hasText:"Invalid"}).waitFor();
      await upload('{"version":1,"title":"Empty","nets":[]}');
      await page.getByText(/Empty project/).waitFor();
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
      await page.close();
      assert.deepEqual(errors,[]);
    }
  } finally { await browser.close(); }
});
