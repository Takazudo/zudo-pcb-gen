import assert from "node:assert/strict";
import test from "node:test";
import { projectId, request } from "../contracts/index.ts";
import { importProject } from "../kicad/index.ts";
import { compareParts, imported, importedForInspection, pairBoard } from "./source.ts";

// Synthetic ground lug: four symbol pins share one exported terminal, landed
// three times. Neither an ERC flag nor the two fixture holes are components.
const id = (n:number) => "00000000-a543-4eee-bbbb-"+String(n).padStart(12,"0");
const instance = (ref:string) =>
  `(instances (project "lug" (path "/${id(1)}" (reference "${ref}"))))`;
const sch = `(kicad_sch (version 20250114) (uuid ${id(1)})
  (lib_symbols (symbol "Lab:PWR_FLAG" (power)
    (symbol "Flag_1_1" (pin power_out line (number 1)))))
  (symbol (lib_id "Lab:Lug") (uuid ${id(2)}) (at 10 10)
    (property "Value" Lug) ${instance("J8")}
    ${[3,4,5,6].map(n=>`(pin 0 (uuid ${id(n)}))`).join(" ")})
  (symbol (lib_id "Lab:PWR_FLAG") (uuid ${id(7)}) (at 20 10)
    (property "Value" PWR_FLAG) (in_bom no) (on_board no)
    ${instance("#FLG88")} (pin 1 (uuid ${id(8)}))))`;
const pcb = `(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal))
  (footprint "Lab:Lug" (property "Reference" J8) (property "Value" Lug)
    (layer "F.Cu") (at 10 10) (uuid ${id(9)})
    ${[10,11,12].map(n=>`(pad 0 smd rect (uuid ${id(n)}) (at 0 ${n})
      (size 1 1) (layers "F.Cu") (net "RETURN"))`).join(" ")})
  ${[20,30].map(n=>`(footprint "Lab:Post" (property "Reference" "REF**")
    (uuid ${id(n)}) (at ${n} 10) (layer "F.Cu")
    (attr board_only exclude_from_pos_files exclude_from_bom)
    (pad "" np_thru_hole circle (at 0 0) (size 3 3) (drill 3) (layers "*.Cu")))`).join(" ")})`;
const net = `(export (version E) (components
  (comp (ref J8) (value Lug) (footprint "Lab:Lug") (sheetpath (tstamps "/"))))
  (nets (net (name RETURN) (node (ref J8) (pin 0)))))`;
async function read(schematic=sch, board=pcb) {
  const result = await importProject(request(projectId("lug"),1,1),"lug",new Map([
    ["lug.kicad_sch",Buffer.from(schematic)],["lug.kicad_pcb",Buffer.from(board)],
  ]));
  if (!result.ok) throw Error(result.diagnostics[0].message);
  return result.snapshot;
}

test("retain every occurrence, mechanical identity and verified flag without inferring a flag net", async () => {
  const {data,revision} = await read();
  const sheet = imported(data,Buffer.from(net));
  const board = data.board!;
  const [lug,flag] = data.sheets[0]!.symbols;
  assert.equal(sheet.parts.length,1);
  assert.deepEqual(sheet.powerFlags,[{ref:"#FLG88",id:flag!.id,pin:flag!.pins[0]!.id}]);
  const pins = sheet.parts[0]!.pins;
  assert.equal(pins.length,1);
  assert.deepEqual(pins[0]!.occurrences,lug!.pins.map(p=>p.id));
  const pair = pairBoard(sheet,board,"exact");
  const pads = board.footprints[0]!.pads;
  assert.deepEqual(pair.onBoard(pins[0]!),pads);
  for (const pad of pads) assert.equal(pair.onSheet(pad),pins[0]);
  const comparison = compareParts({sheet,revision},{board,revision});
  assert.equal(comparison.state,"Matched");
  assert.deepEqual(comparison.mechanical,board.footprints.slice(1).map(f=>f.id));
  assert.equal(comparison.mechanical.length,2);
  for (const hole of board.footprints.slice(1)) assert.equal(pair.onSheet(hole.pads[0]!),undefined);
});

test("reject incomplete identities, conflicting assignments and missing components", async () => {
  const {data} = await read();
  const sheet = imported(data,Buffer.from(net));
  for (const change of ['(net "OTHER")','']) {
    const altered = await read(sch,pcb.replace('(net "RETURN")',change));
    assert.throws(()=>pairBoard(sheet,altered.data.board!,"exact"),/mismatch/);
  }
  const split = net.replace("(nets", "(nets (net (name OTHER) (node (ref J8) (pin 0)))");
  assert.throws(()=>imported(data,Buffer.from(split)),/Invalid netlist terminal/);
  for (const text of [sch.replace("(power)",""),sch.replace("power_out","passive"),
    sch.replaceAll("Lab:PWR_FLAG","Lab:Regulator"),
    sch.replace("on_board no","on_board yes"),sch.replace("in_bom no","in_bom yes"),
    sch.replace("(number 1)","(number 2)"),sch.replace(instance("#FLG88"),""),
    sch.replace("(pin 0 (uuid "+id(4)+"))","(pin 0)"),
    sch.replace("(property \"Value\" PWR_FLAG)",'(property "Footprint" "Lab:Part") (property "Value" PWR_FLAG)')]) {
    const altered = await read(text);
    assert.throws(()=>imported(altered.data,Buffer.from(net)),/Unverified symbol|Unresolved terminal/);
  }
  await assert.rejects(read(sch.replace(id(4),id(3))),/Duplicate UUID/);
});

test("placeholder references alone cannot exempt a footprint", async () => {
  for (const text of [pcb.replace("board_only",""),pcb.replace("np_thru_hole","thru_hole"),
    pcb.replace('(pad ""','(pad 1'),pcb.replace("(uuid "+id(20)+")",""),
    pcb.replace("REF**","J8")]) {
    const {data,revision} = await read(sch,text);
    const sheet = imported(data,Buffer.from(net)), board = data.board!;
    assert.throws(()=>pairBoard(sheet,board,"exact"),/Ambiguous footprint/);
    assert.throws(()=>compareParts({sheet,revision},{board,revision}),/Ambiguous footprint/);
  }
  await assert.rejects(read(sch,pcb.replace(id(30),id(20))),/Duplicate UUID/);
});

test("preconversion budget counts raw symbols and pins before grouping", async () => {
  const {data} = await read();
  const sheet = data.sheets[0]!;
  const lug = sheet.symbols[0]!;
  const bytes = Buffer.from(net);
  for (const count of [256,257,512,513]) {
    const symbols = Array.from({length:count},()=>lug);
    const input = {...data,sheets:[{...sheet,symbols}]};
    // Invalid duplicates reach instance validation only within the budget.
    assert.throws(()=>imported(input,bytes),count>256?/limits/:/Unverified/);
    assert.throws(()=>importedForInspection(input,bytes),count>512?/limits/:/Unverified/);
  }
  const pins = Array.from({length:2049},()=>lug.pins[0]!);
  const oversized = {...data,sheets:[{...sheet,symbols:[{...lug,pins}]}]};
  for (const reader of [imported, importedForInspection])
    assert.throws(()=>reader(oversized,bytes),/limits/);
});
