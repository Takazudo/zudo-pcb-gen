import assert from "node:assert/strict";
import type { Page } from "playwright-core";

async function checkInspector(page:Page, width:number, pad:string) {
  const status=page.getByText("Connected · 1 pad group",{exact:true});
  await status.scrollIntoViewIfNeeded();
  const {clipped,small,overflow}=await status.evaluate(text=>{
    const inspector=text.parentElement!;
    const frame=inspector.getBoundingClientRect();
    const clipped=[...inspector.querySelectorAll("button"),text].filter(el=>{
      const r=el.getBoundingClientRect();
      const intersects=r.right>frame.left && r.left<frame.right && r.bottom>frame.top && r.top<frame.bottom;
      return (el===text || intersects || innerWidth>820) &&
        (r.left<frame.left || r.right>frame.right || r.top<frame.top || r.bottom>frame.bottom);
    }).map(el=>el.textContent);
    const small=[...document.querySelectorAll(".zpg-viewer :is(button,input,select,a)")].filter(el=>{
      const {width,height}=el.getBoundingClientRect();
      return width && height && (width<44 || height<44);
    }).map(el=>el.getAttribute("aria-label") ?? el.textContent);
    const overflow=[...document.querySelectorAll<HTMLElement>(".zpg-viewer :is(button,input,select,a)")].filter(el=>{
      const r=el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      if (el.matches("button") && (el.scrollHeight>el.clientHeight || el.scrollWidth>el.clientWidth)) return true;
      if (inspector.contains(el)) return false;
      return r.left<0 || r.right>innerWidth || r.top<0 || r.bottom>innerHeight;
    }).map(el=>el.getAttribute("aria-label") ?? el.textContent);
    return {clipped,small,overflow};
  });
  assert.deepEqual({width,pad,clipped,small,overflow},{width,pad,clipped:[],small:[],overflow:[]});
  const actions=page.getByLabel("Inspector",{exact:true}).getByRole("button");
  assert.equal(await actions.count(),10);
  await actions.first().focus();
  for(let i=0;i<10;i++){
    if(i) await page.keyboard.press("Tab");
    const action=await actions.nth(i).evaluate(async el=>{
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      const r=el.getBoundingClientRect(), frame=el.parentElement!.getBoundingClientRect();
      return {name:el.textContent,visible:document.activeElement===el && r.top>=frame.top && r.bottom<=frame.bottom &&
        r.left>=frame.left && r.right<=frame.right};
    });
    assert.ok(action.visible,width+"px "+pad+" "+action.name);
  }
}

export async function touchInspector(page:Page, url:string) {
  await page.goto(url);
  assert.ok(await page.evaluate(()=>matchMedia("(pointer: coarse)").matches));
  const select=async (pad:string)=>{
    await page.getByLabel("Board",{exact:true}).selectOption("instance:panel");
    await page.locator('[data-pick="pad:front:front:'+pad+'"]').tap();
    await page.getByRole("button",{name:"Copper",exact:true}).tap();
  };
  await select("upper:chip:2");
  for (const width of [360,767,768,820]) {
    await page.setViewportSize({width,height:width===360?800:900});
    await checkInspector(page,width,"upper:chip:2");
  }
  await page.getByText(/Go to core:out/).tap();
  assert.equal(await page.locator(".zpg-viewer").getAttribute("data-selected"),"pin:core:tap:point:tip");

  for (const width of [821,822,1440]) {
    await page.setViewportSize({width,height:width===1440?960:900});
    for (const [pad,segment] of [["upper:chip:2","west"],["lower:chip:1","east"]] as const) {
      await page.goto(url);
      await select(pad);
      await checkInspector(page,width,pad);
      const contact=page.getByRole("button",{name:"board:front:segment:"+segment,exact:true});
      await page.getByRole("button",{name:"Start path",exact:true}).focus();
      await page.keyboard.press("Shift+Tab");
      assert.ok(await contact.evaluate(el=>{
        const r=el.getBoundingClientRect(), frame=el.parentElement!.getBoundingClientRect();
        return document.activeElement===el && r.top>=frame.top && r.bottom<=frame.bottom &&
          r.left>=frame.left && r.right<=frame.right && el.scrollHeight<=el.clientHeight;
      }),width+"px "+segment);
    }
  }

  // Wider glyphs can wrap the second pin onto another row and push Start path below the fold.
  await page.setViewportSize({width:821,height:900});
  await page.goto(url);
  await page.addStyleTag({content:".zpg-viewer {font-family:monospace}"});
  await select("lower:chip:1");
  await checkInspector(page,821,"lower:chip:1 (monospace)");
}

// Measure before any locator click can scroll the target into view.
export async function fineInspector(page:Page, url:string) {
  const failures:string[]=[];
  for (const width of [360,390,821,822]) {
    await page.setViewportSize({width,height:width===360?800:900});
    for (const [pad,segment] of [["upper:chip:2","west"],["lower:chip:1","east"]] as const) {
      await page.goto(url);
      await page.getByLabel("Board",{exact:true}).selectOption("instance:panel");
      await page.locator('[data-pick="pad:front:front:'+pad+'"]').click();
      await page.getByRole("button",{name:"Copper",exact:true}).click();
      await page.getByText("Disconnected · 2 pad groups",{exact:true}).scrollIntoViewIfNeeded();
      const start=page.getByRole("button",{name:"Start path",exact:true});
      const contact=page.getByRole("button",{name:"board:front:segment:"+segment,exact:true});
      async function check(action:typeof start, step:string, keyboard=false) {
        const box=await action.evaluate(async el=>{
          await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
          const r=el.getBoundingClientRect(), frame=el.parentElement!.getBoundingClientRect();
          const x=r.left+r.width/2, y=r.top+r.height/2;
          return {x,y,hit:el.contains(document.elementFromPoint(x,y)),focus:el.matches(":focus-visible"),
            visible:r.left>=frame.left && r.right<=frame.right && r.top>=frame.top && r.bottom<=frame.bottom};
        });
        if (!box.visible || !box.hit || (keyboard && !box.focus)) failures.push(width+" "+segment+" "+step);
        return box;
      }
      if (width>820) await check(start,"after status");
      await start.evaluate(el=>el.scrollIntoView({block:"nearest",inline:"center"}));
      const box=await check(start,"after scrolling Start path");
      if (width>820) {
        await page.mouse.click(box.x,box.y);
        await page.getByRole("button",{name:"Clear path",exact:true}).waitFor();
        await page.keyboard.press("Escape");
        continue;
      }
      await start.focus();
      await page.keyboard.press("Shift+Tab");
      await check(contact,"Shift+Tab",true);
      await page.keyboard.press("Tab");
      await check(start,"Tab",true);
    }
  }
  assert.deepEqual(failures,[]);
}
