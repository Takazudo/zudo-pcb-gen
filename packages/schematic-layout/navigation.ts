import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { backplane } from "./examples.ts";

// J64 has no LINK[1]. The inspector and the displayed page can legitimately
// disagree while browsing. An explicit navigation request must still work.
export async function checkNavigation(page:Page,shot?:(name:string)=>Promise<void>) {
  const {project,network}=await backplane(true);
  const files = [".kicad_sch",".kicad_pcb",".net"].map(ext=>({
    name:"rack"+ext,mimeType:"application/octet-stream",
    buffer:ext===".net"?Buffer.from(network):Buffer.from(project.original("rack"+ext)),
  }));
  const button = (name:string) => page.getByRole("button",{name,exact:true}).first();
  const picker = page.getByRole("combobox",{name:"Schematic page"});
  const selected = page.locator("#details h3");
  const stage = page.locator("#stage");
  await button("Board").click();
  await page.locator("#circuit-files").setInputFiles(files);
  await page.getByText("Current",{exact:true}).waitFor();
  const pad = stage.locator('[aria-label="LINK[4]"] circle').last();
  assert.equal(await pad.locator("title").textContent(),"J64.4");
  await pad.click({button:"right"});
  await page.getByRole("menuitem",{name:"Show on schematic"}).click();
  assert.equal(await picker.inputValue(),"63");
  assert.equal(await selected.textContent(),"LINK[4]");
  await shot?.("terminal");

  await picker.selectOption("0");
  await page.locator('#nets [title="LINK[1]"]').click();
  await picker.selectOption("63");
  assert.equal(await stage.locator('[aria-label="LINK[1]"]').count(),0);
  await button("Zoom in").click();
  await stage.focus();
  await page.keyboard.press("ArrowRight");
  const camera=()=>stage.locator("svg").getAttribute("style");
  const before=await camera();
  assert.match(before!,/24px.*1.25/);
  await button("Refresh").click();
  await page.getByText("Current",{exact:true}).waitFor();
  assert.equal(await picker.inputValue(),"63");
  assert.equal(await selected.textContent(),"LINK[1]");
  assert.equal(await camera(),before);
  assert.equal(await stage.locator('[aria-label="J64"]').count(),1);
  assert.equal(await stage.locator('[aria-pressed=true]').count(),0);
  await shot?.("browsing");

  // Re-request the same net, then a particular contact by keyboard.
  await page.locator('#nets [title="LINK[1]"]').click();
  assert.equal(await picker.inputValue(),"0");
  await page.keyboard.press("/");
  await page.keyboard.type("J64.4");
  await page.keyboard.press("Enter");
  assert.equal(await picker.inputValue(),"63");
  assert.equal(await selected.textContent(),"LINK[4]");
  await page.keyboard.press("Escape");
  await picker.selectOption("0");
  await button("Board").click();
  await pad.click();
  await button("Schematic").click();
  assert.equal(await picker.inputValue(),"63");
}
