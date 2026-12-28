// Synthetic one-sheet sequencer link. The netlist is a hand-authored test
// oracle in the parser's vE S-expression subset, independent of the PCB.
import { projectId, request } from "../contracts/index.ts";
import { importProject } from "../kicad/index.ts";
import { generateBoard } from "../board-generator/index.ts";
import { example } from "../board-generator/examples.ts";
import { generated, imported } from "./source.ts";

const uuid = (n:number) => "60af815a-7201-4ac7-8000-"+String(n).padStart(12,"0");
const encode = (s:string) => new TextEncoder().encode(s);
const jack = (i:number,ref:string,value:string) => `(symbol (uuid ${uuid(i)}) (lib_id "Lab:Bus")
  (at ${i} 50 0) (property "Reference" "${ref}") (property "Value" "${value}")
  (instances (project "sequencer" (path "/${uuid(1)}" (reference "${ref}") (unit 1))))
  ${[1,2,3,4].map(n => '(pin "'+n+'" (uuid '+uuid(i+n)+'))').join(" ")})`;
// Pin origins spaced vertically, with short stubs ending at local labels.
const wiring = (x:number,names:string[]) => names.map((name,i) =>
  `(wire (pts (xy ${x+4} ${50+4*i}) (xy ${x+9} ${50+4*i})) (uuid ${uuid(x+100+i)}))
   (global_label "${name}" (at ${x+9} ${50+4*i} 0) (uuid ${uuid(x+200+i)}))`).join("\n");
const schematic = `(kicad_sch (version 20250114) (uuid ${uuid(1)})
  (lib_symbols (symbol "Lab:Bus" (symbol "Bus_1_1"
    ${[1,2,3,4].map(n => `(pin passive line (at 4 ${-4*(n-1)} 180) (length 2) (number "${n}"))`).join(" ")})))
  ${wiring(10,["STEP[0]","STEP[1]","CLOCK","GND"])}
  ${wiring(40,["CLOCK","STEP[0]","STEP[1]","GND"])}
  ${jack(10,"J5","Clock output")} ${jack(40,"J6","Expander")})`;
const pcb = `(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
  (footprint "Lab:Header" (property "Reference" "J5") (layer "F.Cu") (at 10 18)
    (pad "1" smd rect (at 0 0) (size 2 2) (layers "F.Cu") (net "STEP[0]"))
    (pad "2" smd rect (at 0 4) (size 2 2) (layers "F.Cu") (net "STEP[1]"))
    (pad "3" smd rect (at 0 8) (size 2 2) (layers "F.Cu") (net "CLOCK"))
    (pad "4" smd rect (at 0 12) (size 2 2) (layers "F.Cu") (net "GND")))
  (footprint "Lab:Header" (property "Reference" "J6") (layer "B.Cu") (at 36 18)
    (pad "1" smd rect (at 0 0) (size 2 2) (layers "B.Cu") (net "CLOCK"))
    (pad "2" smd rect (at 0 4) (size 2 2) (layers "B.Cu") (net "STEP[0]"))
    (pad "3" smd rect (at 0 8) (size 2 2) (layers "B.Cu") (net "STEP[1]"))
    (pad "4" smd rect (at 0 12) (size 2 2) (layers "B.Cu") (net "GND"))
    (pad "4" smd rect (at 4 12) (size 2 2) (layers "B.Cu") (net "GND"))))`;
export const exported = `(export (version E) (components
  (comp (ref J5) (value "Clock output") (sheetpath (tstamps "/")))
  (comp (ref J6) (value Expander) (sheetpath (tstamps "/"))))
  (nets
    (net (name "STEP[0]") (node (ref J5) (pin 1)) (node (ref J6) (pin 2)))
    (net (name "STEP[1]") (node (ref J5) (pin 2)) (node (ref J6) (pin 3)))
    (net (name "CLOCK") (node (ref J5) (pin 3)) (node (ref J6) (pin 1)))
    (net (name "GND") (node (ref J5) (pin 4)) (node (ref J6) (pin 4)))))`;

export async function sequencer() {
  const result = await importProject(request(projectId("test"),1,1),"sequencer",new Map([
    ["sequencer.kicad_sch",encode(schematic)],["sequencer.kicad_pcb",encode(pcb)],
  ]));
  if (!result.ok) throw Error(result.diagnostics[0].message);
  const project = result.snapshot.data;
  return { sheet:imported(project,encode(exported)), project, board:project.board! };
}

export async function compile(name:"divider"|"parallel") {
  const {ticket,circuit,layout} = example(name);
  const result = await generateBoard(ticket,circuit,layout);
  if (!result.ok) throw Error(result.diagnostics[0].message);
  const { compilation,board } = result.snapshot.data;
  return { sheet:generated(compilation.circuit), board, files:[
    {name:name+".json",buffer:circuit},
    {name:name+".kicad_pcb",buffer:encode(result.snapshot.data.pcb.text)},
  ] };
}

// A synthetic 64-port expander backplane. By default every header routes the same
// eight signals. The navigation variant moves J64.1 from LINK[1] to LINK[2].
export async function backplane(variant:boolean|"crossing"|"prefix"=false) {
  const number = (port:number,pin:number) => variant==="prefix" && port===64 && pin===2 ? 40 : pin;
  const ports = Array.from({length:64},(_,i)=>i+1);
  const lines = Array.from({length:8},(_,i)=>i+1);
  const sheet = `(kicad_sch (version 20250114) (uuid ${uuid(1)})
    ${ports.map(n=>`(symbol (uuid ${uuid(10*n)}) (lib_id "Lab:Header") (at ${n*10} 50 0)
      (property "Reference" "J${n}") (property "Value" "Link")
      (instances (project "rack" (path "/${uuid(1)}" (reference "J${n}") (unit 1))))
      ${lines.map(i=>`(pin "${number(n,i)}" (uuid ${uuid(10*n+i)}))`).join(" ")})`).join(" ")})`;
  const signal = (port:number,pin:number) => {
    if (port===64 && pin===1 && variant==="crossing") return 8;
    if (port===64 && pin===1 && variant===true) return 2;
    return pin;
  };
  const network = `(export (version E) (components
    ${ports.map(n=>`(comp (ref J${n}) (value Link) (sheetpath (tstamps "/")))`).join(" ")})
    (nets ${lines.map(i=>`(net (name "LINK[${i}]")
      ${ports.flatMap(n=>lines.filter(pin=>signal(n,pin)===i)
        .map(pin=>`(node (ref J${n}) (pin ${number(n,pin)}))`)).join(" ")})`).join(" ")}))`;
  const pcb = `(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
    ${ports.map(n=>`(footprint "Lab:Header" (property "Reference" "J${n}") (layer "F.Cu") (at ${n*4} 0)
      ${lines.map(i=>`(pad "${number(n,i)}" smd rect (at 0 ${i*4}) (size 2 2) (layers "F.Cu") (net "LINK[${signal(n,i)}]"))`).join(" ")})`).join(" ")})`;
  const result = await importProject(request(projectId("rack"),1,1),"rack",new Map([
    ["rack.kicad_sch",encode(sheet)],["rack.kicad_pcb",encode(pcb)],
  ]));
  if (!result.ok) throw Error(result.diagnostics[0].message);
  const project = result.snapshot.data;
  return { sheet:imported(project,encode(network)), board:project.board!,project,network };
}
