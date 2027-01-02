import { readFileSync } from "node:fs";
import type { Page } from "playwright-core";
import assert from "node:assert/strict";

const fixture = readFileSync("packages/scene/fixtures/prism.kicad_pcb");

export async function checkScene(page:Page, shot:(name:string)=>Promise<void>) {
  const width=page.viewportSize()!.width;
  const press=(key:string)=>page.keyboard.press(key);
  const focus=()=>page.evaluate(()=>document.activeElement?.tagName);
  const click=(name:string)=>page.getByRole("button",{name,exact:true}).first().click();
  await page.locator("#stage svg").waitFor();
  await click("PULSE");
  await click("Zoom in");
  await click("3D");
  assert.equal(await focus(),"CANVAS");
  assert.equal(await page.locator("#title").textContent(),"Independent PCB");
  for (const selector of ["#nets","#inspector","#search","#tools","[data-command=open]","[data-command=refresh]"])
    assert.ok(await page.locator(selector).isHidden());
  await shot("scene-empty");
  await page.getByText(/3D unavailable/).waitFor();
  const input=page.locator("#stage input");
  const load=(buffer:Buffer)=>input.setInputFiles({name:"long".repeat(16)+".kicad_pcb",mimeType:"application/octet-stream",buffer});
  if (width===390 || width===1440) {
    await click("Application menu");
    assert.equal(await page.getByRole("menuitem",{name:"Open JSON"}).count(),0);
    const chooser=page.waitForEvent("filechooser");
    await page.getByRole("menuitem",{name:"Open PCB"}).click();
    await (await chooser).setFiles({name:"invalid.kicad_pcb",mimeType:"application/octet-stream",buffer:Buffer.from("bad")});
  } else await load(Buffer.from("bad"));
  await page.getByText(/Invalid or unsupported/).waitFor();
  // Pan the empty stage far enough to hide the entire board if inherited.
  const canvas=page.locator("#stage canvas");
  const empty=(await canvas.boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.move(empty.x+empty.width-3,empty.y+empty.height-3);
  await page.mouse.down();
  await page.mouse.move(empty.x+3,empty.y+3,{steps:4});
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const chooser=page.waitForEvent("filechooser");
  await click("Open PCB");
  await (await chooser).setFiles({name:"long".repeat(16)+".kicad_pcb",mimeType:"application/octet-stream",buffer:fixture});
  await page.getByText(/40 × 24 × 2 mm/).waitFor();
  const painted=()=>canvas.evaluate(element=>{
    const c=element as HTMLCanvasElement;
    const data=c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;
    let count=0;
    for (let i=3;i<data.length;i+=4) if (data[i]) count++;
    return count;
  });
  assert.ok(await painted()>1000,"first board must be visible after an empty-stage drag");
  const pixels=()=>canvas.evaluate(c=>(c as HTMLCanvasElement).toDataURL());
  const front=await pixels();
  const rect=(await canvas.boundingBox())!;
  assert.ok(rect.height>160 && rect.width>280);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  assert.equal(await page.locator("#stage button").first().evaluate(b=>getComputedStyle(b).height),"32px");
  await shot("scene");
  const highlight=page.getByLabel("Highlight PCB net");
  await press("/");
  assert.equal(await focus(),"SELECT");
  await highlight.selectOption("Lamp");
  assert.ok(front!==await pixels());
  const lit=await pixels();
  await click("Application menu");
  const menu=page.locator("#popup");
  await menu.waitFor({state:"visible"});
  await canvas.click({position:{x:rect.width-40,y:rect.height-40}});
  const dismissed=await menu.isHidden();
  if (!dismissed) await page.keyboard.press("Escape");
  await load(Buffer.from(fixture.toString().replace("start 13 24","start bad 24")));
  await page.waitForFunction(()=>!document.querySelector("#stage [role=status]")!.textContent!.includes("Loading"));
  assert.deepEqual({dismissed,stale:await page.getByText(/Stale/).isVisible(),
    highlight:await highlight.inputValue(),preserved:lit===await pixels()},
    {dismissed:true,stale:true,highlight:"Lamp",preserved:true});
  await shot("scene-stale");
  await highlight.focus();
  await press("Escape");
  assert.equal(await focus(),"CANVAS");
  assert.equal(await highlight.inputValue(),"");
  assert.ok(front===await pixels());
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(front!==await pixels());
  await page.keyboard.press("0");
  assert.ok(front===await pixels());
  await click("Rear");
  const rear=await pixels();
  assert.ok(front!==rear);
  await click("Parts");
  assert.ok(rear!==await pixels());
  await click("Mask");
  await canvas.hover();
  const beforeDrag=await pixels();
  await page.mouse.down();
  await page.mouse.move(rect.x+80,rect.y+20);
  await page.mouse.up();
  assert.ok(beforeDrag!==await pixels());
  assert.equal(await page.locator("#stage").evaluate(stage=>(stage as HTMLElement).onpointermove),null);
  await canvas.focus();
  await page.keyboard.press("+");
  await page.keyboard.press("Shift+ArrowLeft");
  const moved=await pixels();
  await load(Buffer.from("incomplete"));
  await page.getByText(/Stale · Invalid or unsupported/).waitFor();
  assert.ok(moved===await pixels());
  await load(fixture);
  await page.getByText(/Stale/).waitFor({state:"hidden"});
  await shot("scene-recovered");
  await click("Checks");
  assert.equal(await page.locator("#stage").evaluate(stage=>typeof (stage as HTMLElement).onpointerdown),"function");
  await click("3D");
  assert.ok(moved===await pixels());
  await click("Application menu");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute("aria-label")),"Application menu");
  await press("1");
  assert.equal(await page.locator("#details h3").textContent(),"PULSE");
  assert.equal(await page.getByRole("button",{name:"Fit drawing"}).innerText(),"125%");
  assert.ok(await page.getByRole("button",{name:"Board",exact:true}).evaluate(b=>document.activeElement===b));
  await press("3");
  assert.equal(await focus(),"CANVAS");
  assert.ok(moved===await pixels());
  await highlight.selectOption("Lamp");
  await load(Buffer.from(fixture.toString().replaceAll("Lamp","PULSE")));
  await page.getByText(/Highlight cleared/).waitFor();
  assert.equal(await highlight.inputValue(),"");
  await highlight.selectOption("PULSE");
  await canvas.focus();
  await press("c");
  await page.locator("dialog[open]").waitFor();
  await press("Escape");
  await page.locator("dialog[open]").waitFor({state:"hidden"});
  assert.equal(await focus(),"CANVAS");
  assert.equal(await highlight.inputValue(),"PULSE");
  await press("Escape");
  assert.equal(await highlight.inputValue(),"");
  await highlight.selectOption("PULSE");
  await canvas.focus();
  await press("1");
  assert.equal(await page.locator("#details h3").textContent(),"PULSE");
  await click("ENABLE");
  await press("3");
  assert.equal(await highlight.inputValue(),"PULSE");
  await press("Escape");
  await press("1");
  assert.equal(await page.locator("#details h3").textContent(),"ENABLE");

  if (width!==390 && width!==1440) return;
  await page.reload();
  await page.locator("#stage svg").waitFor();
  await press("3");
  await page.keyboard.down("Shift");
  for (let i=0;i<Math.ceil(width/20)+5;i++) await press("ArrowLeft");
  await page.keyboard.up("Shift");
  await load(fixture);
  await page.getByText(/40 × 24 × 2 mm/).waitFor();
  assert.ok(await painted()>1000,"first board must be visible after empty-stage keyboard pan");

  const panel=(body:string)=>Buffer.from(`(kicad_pcb (version 20240108) (general (thickness 1.6))
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))
    (gr_rect (start 0 0) (end 24 16) (layer "Edge.Cuts")) ${body})`);
  const status=page.locator("#stage [role=status]");
  await load(panel(["B.Cu","F.Mask","B.SilkS"].map(layer=>
    `(gr_poly (pts (xy 1 1) (xy 4 2) (xy 3 6)) (fill solid) (layer "${layer}"))`).join("")));
  await status.getByText(/Board polygons omitted · B.Cu, F.Mask/).waitFor();
  assert.doesNotMatch(await status.innerText(),/B.SilkS/);
  await shot("scene-artwork");
  await load(Buffer.from("interrupted"));
  await page.getByText(/Stale · Invalid/).waitFor();
  assert.match(await status.innerText(),/Board polygons omitted/);
  const contact=(attrs:string)=>panel(`(footprint "Lab:Contact" (layer "F.Cu") (at 12 8)
    (property "Reference" "J7") ${attrs}
    (pad "8" thru_hole circle (at 0 0) (size 5 5) (drill 2.4) (layers "*.Cu" "*.Mask")))`);
  await load(contact("(attr exclude_from_pos_files exclude_from_bom)"));
  await page.getByText(/1 drills/).waitFor();
  assert.doesNotMatch(await status.innerText(),/Stale|polygons omitted|Missing models/);
  const centre=()=>canvas.evaluate(element=>{
    const c=element as HTMLCanvasElement;
    return [...c.getContext("2d")!.getImageData(c.width/2,c.height/2,1,1).data];
  });
  for (const side of ["Front","Rear"]) {
    await click(side);
    assert.equal((await centre())[3],0,side+" bore must be clear");
    await shot("scene-bare-"+side);
  }
  await load(contact(""));
  await page.getByText(/Missing models · amber placeholders/).waitFor();
  await click("Front");
  const [red,,blue,alpha]=await centre();
  assert.ok(alpha!>0 && red!>blue!,"ordinary component retains amber fallback");
  await shot("scene-ordinary");

  const curved=fixture.toString().split(" (gr_rect")[0]+`
    (gr_line (start 10 20) (end 50 20) (layer "Edge.Cuts"))
    (gr_arc (start 50 44) (mid 62 32) (end 50 20) (layer "Edge.Cuts"))
    (gr_line (start 10 44) (end 50 44) (layer "Edge.Cuts"))
    (gr_line (start 10 20) (end 10 44) (layer "Edge.Cuts"))
    (gr_circle (center 36 32) (end 41 32) (layer "Edge.Cuts")))`;
  await load(Buffer.from(curved));
  await page.getByText(/52 × 24 × 2 mm/).waitFor();
  for (const side of ["Front","Rear"]) {
    await click(side);
    const samples=await canvas.evaluate(element=>{
      const c=element as HTMLCanvasElement;
      const scale=Math.min(.85*c.width,.92*c.height)/Math.hypot(52,24,2);
      return [[0,0],[10,0],[23,0],[23,10]].map(([x,y])=>
        c.getContext("2d")!.getImageData(c.width/2+x!*scale,c.height/2+y!*scale,1,1).data[3]);
    });
    assert.deepEqual(samples,[0,255,255,0],side+" cutout, stock, arc and empty corner");
  }
  const last=await pixels();
  await load(Buffer.from(curved.replace("mid 62 32","mid 50 32")));
  await page.getByText(/Stale · Degenerate outline arc/).waitFor();
  assert.equal(await pixels(),last);

  for (const [edges,message] of [
    ["(gr_poly (pts (xy 3.2 9.6) (xy 6.4 19.2) (xy 9.6 28.8)) (layer Edge.Cuts))",
      /Stale · Degenerate board outline/],
    ["(gr_poly (pts (xy 3.2 9.6) (xy 9.6 28.8) (xy 96 0)) (layer Edge.Cuts))"+
      "(gr_poly (pts (xy 6.4 19.2) (xy 32 16) (xy 32 19.2)) (layer Edge.Cuts))",
      /Stale · Intersecting or touching board outline/],
  ] as const) {
    await load(Buffer.from(fixture.toString().replace(/\(gr_rect .*/,edges)));
    await page.getByText(message).waitFor();
    assert.equal(await pixels(),last);
  }

  await page.addInitScript(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
  await page.reload();
  await page.locator("#stage svg").waitFor();
  await press("3");
  await page.getByText("Canvas rendering is disabled.").waitFor();
  assert.ok(await page.getByRole("button",{name:"Open PCB"}).isDisabled());
  await click("Application menu");
  assert.equal(await page.getByRole("menuitem",{name:"Open PCB"}).count(),0);
  await press("End");
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),"Shortcuts");
  await shot("scene-no-canvas");
  await press("Escape");
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute("aria-label")),"Application menu");
  await press("/");
  assert.equal(await focus(),"CANVAS");
}
