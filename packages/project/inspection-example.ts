// Isolated Node recipe. A synthetic port shares DATA and REF with a receiver.
// The second board repeats the labels deliberately and has no sheet evidence.
import { readFileSync } from "node:fs";
import { encode } from "./check.ts";
import { checksum } from "./portable.ts";

export async function probePair() {
  const read = (ext: string) => readFileSync(new URL("./fixtures/probe." + ext, import.meta.url));
  const pcb = read("kicad_pcb"), sheet = read("kicad_sch");
  const nets = Buffer.from(`(export (version E) (components
    (comp (ref U1) (value Receiver) (sheetpath (tstamps "/")))
    (comp (ref J2) (value Port) (sheetpath (tstamps "/"))))
    (nets (net (name DATA) (node (ref U1) (pin 1)) (node (ref J2) (pin 1)))
          (net (name REF) (node (ref U1) (pin 2)) (node (ref J2) (pin 2)))))`);
  const resources = new Map<string,Uint8Array>([
    ["boards/input/probe.kicad_pcb",pcb], ["boards/input/probe.kicad_sch",sheet],
    ["boards/input/probe.net",nets], ["boards/output/probe.kicad_pcb",pcb],
  ]);
  const boards = [
    {id:"input",stem:"probe",silk:true,pcb:await checksum(pcb),schematic:await checksum(sheet),netlist:await checksum(nets)},
    {id:"output",stem:"probe",pcb:await checksum(pcb)},
  ];
  const instances = boards.map(({id},i) => ({id:"slot"+i, design:id,
    transform:{origin:["0","0","0"],translation:["0","0",String(i*9)]}}));
  const manifestBytes = encode({version:3,product:"probe",boards,assembly:{version:1,instances,pairs:[]}});
  return {manifestBytes,resources};
}
