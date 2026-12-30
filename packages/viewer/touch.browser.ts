import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export async function touchInspector(page:Page, url:string) {
  await page.goto(url);
  assert.ok(await page.evaluate(()=>matchMedia("(pointer: coarse)").matches));
  await page.getByLabel("Board",{exact:true}).selectOption("instance:panel");
  await page.locator('[data-pick="pad:front:front:upper:chip:2"]').tap();
  await page.getByRole("button",{name:"Copper",exact:true}).tap();
  const status=page.getByText("Connected · 1 pad group",{exact:true});
  for (const width of [360,767,768,820]) {
    await page.setViewportSize({width,height:width===360?800:900});
    await status.scrollIntoViewIfNeeded();
    const {clipped,small}=await status.evaluate(text=>{
      const frame=text.parentElement!.getBoundingClientRect();
      const clipped=[...text.parentElement!.querySelectorAll("button"),text].filter(el=>{
        const r=el.getBoundingClientRect();
        return (el===text || (r.right>frame.left && r.left<frame.right)) &&
          (r.left<frame.left || r.right>frame.right || r.top<frame.top || r.bottom>frame.bottom);
      }).map(el=>el.textContent);
      const small=[...document.querySelectorAll(".zpg-viewer :is(button,input,select,a)")].filter(el=>{
        const {width,height}=el.getBoundingClientRect();
        return width && height && (width<44 || height<44);
      }).map(el=>el.getAttribute("aria-label") ?? el.textContent);
      return {clipped,small};
    });
    assert.deepEqual({clipped,small},{clipped:[],small:[]});
  }
  await page.getByText(/Go to core:out/).tap();
  assert.equal(await page.locator(".zpg-viewer").getAttribute("data-selected"),"pin:core:tap:point:tip");
}
