import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { twoBoard } from "../project/examples.ts";
import { compileProject, readProject, toView } from "../project/index.ts";
import { encode } from "../project/check.ts";

export async function stackSample(repeat=false) {
  const {manifestBytes,resources}=twoBoard();
  if (repeat) {
    const source=JSON.parse(new TextDecoder().decode(resources.get("assembly.json")));
    const panel=structuredClone(source.instances[1]);
    panel.id="another-long-panel";
    panel.transform.translation[0]="50";
    source.instances.push(panel,{id:"spare",design:"front"});
    resources.set("assembly.json",encode(source));
  }
  return toView(await compileProject(await readProject(manifestBytes,resources)));
}

export async function assemblyBrowser(page:Page,url:string,shot:(page:Page,label:string)=>Promise<void>) {
  const data=await stackSample();
  await page.goto(url);
  await page.waitForFunction(()=>!!window.mount);
  await page.evaluate(data=>{
    window.a=window.mount(document.getElementById("a")!,{data,view:"3d",height:850});
  },data);
  const host=page.locator("#a .zpg-viewer"), canvas=host.locator("canvas");
  const button=(name:string)=>host.getByRole("button",{name,exact:true});
  const choose=(scope:string)=>host.getByLabel("Board",{exact:true}).selectOption("instance:"+scope);
  const check=async(scope:string,id="")=>{
    assert.equal(await host.getAttribute("data-scope"),scope?"instance:"+scope:"");
    assert.equal(await host.getAttribute("data-selected"),id);
  };
  // Independent bounds in mm. Both originals are centred on (0,0).
  // Turning the 46 by 36 panel gives a 46 by 46 union. Body tops
  // extend to 13.6 + 1.6 + 0.6. A third copy extends X from -23 to 68.
  async function point(x:number,y:number,repeat=false) {
    const rect=await canvas.boundingBox();
    assert.ok(rect && rect.height>80);
    const scale=Math.min(.85*rect.width,.92*rect.height)/Math.hypot(repeat?91:46,46,15.8);
    return {x:rect.x+rect.width/2+(x-(repeat?22.5:0))*scale,y:rect.y+rect.height/2+y*scale};
  }
  async function click(x:number,y:number,repeat=false) {
    const p=await point(x,y,repeat);
    await page.mouse.click(p.x,p.y);
  }
  const settle=()=>page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  for (const width of [390,819,820,821,1440]) {
    await page.setViewportSize({width,height:900});
    await button("Front").click();
    await settle();
    // Upper R1 at (117,71) relative to (123,78), turned +90°.
    await click(7,-6);
    await check("panel","front:upper");
    assert.equal(await host.evaluate(h=>h.scrollWidth<=h.clientWidth),true);
    assert.equal(await button("Front").evaluate(b=>b.clientHeight+2),32);
    await shot(page,"assembly-front-"+width);
    await button("Rear").click();
    await click(0,0);
    await check("base");
    await button("Reset").click();
    await host.locator(".zpg-stage").press("ArrowDown");
    await shot(page,"assembly-tilt-"+width);
  }
  await button("Rear").click();
  await click(2,2);
  await check("base","board:core:segment:bridge");
  await button("Front").click();
  await click(7,-4.5);
  await check("panel","pad:front:front:upper:chip:2");
  await button("Isolate").click();
  assert.equal(await canvas.getAttribute("aria-label"),"Assembly · panel");
  await button("Local").click();
  assert.equal(await canvas.getAttribute("aria-label"),"Illustrative board · front");
  await button("Assembly").click();
  await check("panel","pad:front:front:upper:chip:2");
  await button("Hide panel").click();
  await check("");
  await click(0,0);
  await check("base");
  await button("Hide base").click();
  await host.getByText(/All boards hidden/).waitFor();
  await button("Reset").click();
  const repeated=await stackSample(true);
  await page.evaluate(data=>window.a.update(data),repeated);
  assert.match(await host.innerText(),/spare unplaced · omitted/);
  await button("Front").click();
  await click(57,-6,true);
  await check("another-long-panel","front:upper");
  await host.locator(".zpg-list").getByText("OUT",{exact:true}).click();
  await check("another-long-panel","net:front:front:middle");
  // Compare actual copper pixels. Same design, same net ID, different occurrence.
  async function yellow(x:number) {
    const p=await point(x,0,true);
    return canvas.evaluate((el,p)=>{
      const c=el as HTMLCanvasElement, r=c.getBoundingClientRect();
      const bytes=c.getContext("2d")!.getImageData(p.x-r.left-2,p.y-r.top-2,5,5).data;
      return bytes.some((n,i)=>i%4===0 && n>200 && bytes[i+1]!>190 && bytes[i+2]!<170);
    },p);
  }
  assert.ok(await yellow(57));
  assert.ok(!await yellow(7));
  await shot(page,"assembly-repeat");
  await choose("panel");
  await check("panel");
  await click(7,-6,true);
  await check("panel","front:upper");
  await page.evaluate(()=>window.a.update({version:99}));
  assert.match(await host.innerText(),/Stale snapshot/);
  await check("panel","front:upper");
  await page.evaluate(data=>window.a.update(data),data);
  await check("panel","front:upper");
  assert.doesNotMatch(await host.innerText(),/Stale snapshot/);
  // Fractional embed layout. On WebKit an integer click at CSS row 77
  // used to scale down into backing row 76, just outside the painted part.
  await button("Front").click();
  await host.locator(".zpg-stage").press("Escape");
  await canvas.evaluate(el=>{
    el.style.width="342px";
    el.style.height="187.4375px";
    el.style.justifySelf="start";
    el.style.alignSelf="start";
    el.parentElement!.style.height="187.4375px";
    el.parentElement!.style.flex="none";
  });
  await settle();
  await page.waitForFunction(()=>document.querySelector("canvas")?.width===342);
  const pixel=await canvas.evaluate(el=>{
    const c=el as HTMLCanvasElement;
    const rect=c.getBoundingClientRect();
    const pixel=[...c.getContext("2d")!.getImageData(189,77,1,1).data];
    el.dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:rect.x+189,clientY:rect.y+77}));
    return pixel;
  });
  assert.deepEqual(pixel,[245,191,109,255]);
  await check("panel","front:upper");
  await page.evaluate(()=>window.a.dispose());
}

export async function occurrenceFocus(page:Page,base:string,data:Awaited<ReturnType<typeof stackSample>>) {
  await page.setViewportSize({width:390,height:900});
  for (const route of ["/","/nested/index.html","/offline.html","/embed"]) for (const panel of [false,true]) {
    await page.goto(base+route);
    if (route==="/embed") {
      await page.waitForFunction(()=>!!window.mount);
      await page.evaluate(data=>{
        window.a=window.mount(document.getElementById("a")!,{data,height:850});
      },data);
    }
    if (panel) await page.getByLabel("Board",{exact:true}).selectOption("instance:panel");
    await page.getByRole("button",{name:"3D",exact:true}).click();
    if (panel) {
      await page.locator("canvas").click({position:{x:8,y:8}});
      assert.equal(await page.locator(".zpg-viewer").getAttribute("data-scope"),"instance:panel");
    } else await page.locator(".zpg-stage").focus();
    for (let i=0;i<3;i++) await page.keyboard.press("Tab");
    // Measure before any locator action can scroll a clipped button into view.
    async function position(name:string,keyboard:boolean) {
      const box=await page.locator('[data-occurrence="instance:panel"]').evaluate(async b=>{
        await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
        const r=b.getBoundingClientRect(), parent=b.parentElement!.getBoundingClientRect();
        const label=document.createRange();
        label.selectNodeContents(b);
        const text=label.getBoundingClientRect();
        return {text:b.textContent,focused:b===document.activeElement,outline:getComputedStyle(b).outlineWidth,
          x:r.x,y:r.y,width:r.width,height:r.height,visible:text.left>=r.left && text.right<=r.right &&
          r.left>=Math.max(0,parent.left) &&
          r.right<=Math.min(innerWidth,parent.right) && r.top>=Math.max(0,parent.top) &&
          r.bottom<=Math.min(innerHeight,parent.bottom)};
      });
      assert.equal(box.text,name+" panel");
      assert.ok(box.focused && box.visible && box.width>0 && box.height>0,route+" "+JSON.stringify(box));
      if (keyboard) assert.equal(box.outline,"2px");
      return box;
    }
    const start=await position("Hide",true);
    for (const keyboard of [true,false]) for (const name of ["Show","Hide"]) {
      if (keyboard) await page.keyboard.press("Enter");
      else await page.mouse.click(start.x+start.width/2,start.y+start.height/2);
      const current=await position(name,keyboard);
      assert.ok(Math.abs(current.x-start.x)<=1 && Math.abs(current.y-start.y)<=1,route+" moved "+name);
    }
    if (route==="/embed") await page.evaluate(()=>window.a.dispose());
  }
}
