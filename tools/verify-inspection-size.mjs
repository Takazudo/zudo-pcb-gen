// Separate preconversion exercise. This never invokes authored projection,
// schematic layout, contact search, native tools or browser rendering.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inspectProject, resourceLimit } from "../packages/project/inspection.ts";
import { checksum } from "../packages/project/portable.ts";
import { encode } from "../packages/project/check.ts";

if (process.argv[2] !== "--worker") {
  const child = spawnSync(process.execPath, ["--max-old-space-size=384", fileURLToPath(import.meta.url), "--worker"],
    { timeout: 60000, killSignal: "SIGKILL", encoding: "utf8" });
  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  console.log(child.stdout.trim());
} else {
  const start = performance.now();
  const uuid = n => "00000000-4321-4abc-8fed-" + String(n).padStart(12,"0");
  const cells = Array.from({length:320},(_,i)=>i);
  const pins = [1,2,3];
  const sheet = Buffer.from(`(kicad_sch (version 20250114) (uuid ${uuid(0)})
    ${cells.map(i=>`(symbol (lib_id "Test:Cell") (at ${i} 1) (uuid ${uuid(4*i+1)})
      (property "Value" "Cell")
      (instances (project "grid" (path "/${uuid(0)}" (reference "U${i}"))))
      ${pins.map(p=>`(pin ${p} (uuid ${uuid(4*i+1+p)}))`).join("")})`).join("")})`);
  const netlist = Buffer.from(`(export (version E) (components
    ${cells.map(i=>`(comp (ref U${i}) (value Cell) (sheetpath (tstamps "/")))`).join("")})
    (nets ${pins.map(p=>`(net (name N${p}) ${cells.map(i=>`(node (ref U${i}) (pin ${p}))`).join("")})`).join("")}))`);
  const pcb = Buffer.from(`(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal))
    ${cells.map(i=>`(footprint "Test:Cell" (layer "F.Cu") (at ${i} 1) (property "Reference" "U${i}")
      (property "Value" Cell)
      ${pins.map(p=>`(pad ${p} smd rect (at 0 ${p}) (size 0.4 0.4) (layers "F.Cu") (net "N${p}"))`).join("")})`).join("")}
    ${Array.from({length:5000},(_,i)=>`(segment (start ${i%320} 1) (end ${i%320} 2)
      (width 0.15) (layer "F.Cu") (net "N1"))`).join("")}
    (zone (layer "F.Cu") (net "N1") (filled_polygon (layer "F.Cu") (pts
      ${Array.from({length:65000},(_,i)=>`(xy ${i%320}.123 ${Math.floor(i/320)}.456)`).join("")})))
    ${"# synthetic comment for byte budget\n".repeat(110000)})`);
  assert.ok(pcb.length > 5200000 && pcb.length <= resourceLimit);
  const manifest = encode({version:3,product:"grid",boards:[{id:"panel",stem:"grid",
    pcb:await checksum(pcb),schematic:await checksum(sheet),netlist:await checksum(netlist)}]});
  const files = new Map([["boards/panel/grid.kicad_pcb",pcb],["boards/panel/grid.kicad_sch",sheet],["boards/panel/grid.net",netlist]]);
  const controller = new AbortController();
  const interrupted = inspectProject(manifest,files,undefined,controller.signal);
  controller.abort();
  await assert.rejects(interrupted,{name:"AbortError"});
  const view = await inspectProject(manifest,files);
  const [b] = view.boards;
  assert.equal(b.parts.length,320);
  assert.equal(b.footprints.length,320);
  assert.equal(b.footprints.flatMap(f=>f.pads).length,960);
  assert.equal(b.traces.length,5000);
  assert.equal(b.zones[0].fills[0].points.length,65000);
  files.set("boards/panel/grid.kicad_pcb",Buffer.alloc(resourceLimit+1));
  await assert.rejects(inspectProject(manifest,files),/Oversized/);
  const maxRSSKiB = process.resourceUsage().maxRSS;
  assert.ok(maxRSSKiB < 768*1024);
  console.log({pcbBytes:pcb.length,viewBytes:encode(view).length,maxRSSKiB,elapsedMs:Math.round(performance.now()-start)});
}
