import assert from "node:assert/strict";
import type { Page } from "playwright-core";

async function checkInspector(page:Page, width:number) {
  const status=page.getByText("Connected · 1 pad group",{exact:true});
  await status.scrollIntoViewIfNeeded();
  const {clipped,small}=await status.evaluate(text=>{
    const frame=text.parentElement!.getBoundingClientRect();
    const clipped=[...text.parentElement!.querySelectorAll("button"),text].filter(el=>{
      const r=el.getBoundingClientRect();
      const intersects=r.right>frame.left && r.left<frame.right && r.bottom>frame.top && r.top<frame.bottom;
      return (el===text || intersects) &&
        (r.left<frame.left || r.right>frame.right || r.top<frame.top || r.bottom>frame.bottom);
    }).map(el=>el.textContent);
    const small=[...document.querySelectorAll(".zpg-viewer :is(button,input,select,a)")].filter(el=>{
      const {width,height}=el.getBoundingClientRect();
      return width && height && (width<44 || height<44);
    }).map(el=>el.getAttribute("aria-label") ?? el.textContent);
    return {clipped,small};
  });
  assert.deepEqual({width,clipped,small},{width,clipped:[],small:[]});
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
    await checkInspector(page,width);
  }
  await page.getByText(/Go to core:out/).tap();
  assert.equal(await page.locator(".zpg-viewer").getAttribute("data-selected"),"pin:core:tap:point:tip");

  for (const width of [821,822,1440]) {
    await page.setViewportSize({width,height:width===1440?960:900});
    for (const [pad,segment] of [["upper:chip:2","west"],["lower:chip:1","east"]] as const) {
      await page.goto(url);
      await select(pad);
      await checkInspector(page,width);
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
}
