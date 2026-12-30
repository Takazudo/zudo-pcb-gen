import { preflightHierarchy } from "./hierarchy.ts";
import { readCircuit, sha256 } from "../../../../../packages/circuit/index.ts";
import { objectId, projectId, revision, sameRevision, sourceId, type ObjectId, type Request, type Revision, type Snapshot } from "../../../../../packages/contracts/index.ts";
import { importProject, type Board } from "../../../../../packages/kicad/index.ts";
import { layout } from "../../../../../packages/schematic-layout/index.ts";
import { inspectCopper, type Inspection } from "../../../../../packages/connectivity/index.ts";
import { compareParts, generated, imported, pairBoard, type CircuitSheet } from "../../../../../packages/schematic-layout/source.ts";
import type { Drawing, Net, Pin, Project } from "../../../../../packages/ui/project.ts";

// Only the accepted drawing can provide its own pin/land mapping. Never bind
// by project title or net ID, both of which may recur on replacement.
type Land = Pin & { terminal:ObjectId; id:ObjectId; pad:Board["footprints"][number]["pads"][number] };
type Binding = ReturnType<typeof projectDrawing> & {
  ticket:Request; revision:Revision; pcb:Blob; filename:string;
  graph:Inspection|undefined; unavailable:string;
};
const bindings = new WeakMap<Drawing,Binding>();
export function bindingFor(snapshot?:Snapshot<Drawing>) {
  if (!snapshot) return;
  const bound = bindings.get(snapshot.data);
  return bound && sameRevision(bound.revision,snapshot.revision) ? bound : undefined;
}

function projectDrawing(title:string,sheet:CircuitSheet,board:Board,local:boolean,revision:Revision) {
  // Reject invalid symbol and terminal identities before Session accepts the read.
  layout(sheet);
  const pair = pairBoard(sheet,board,local?"local":"exact");
  const comparison = compareParts({sheet,revision},{board,revision});
  const physical = new Map<ObjectId,string>(), logical = new Map<string,ObjectId>();
  const byPad = new Map<string,Land>();
  const lands = new Map<ObjectId,Land[]>();
  const pads = board.footprints.flatMap(fp=>fp.pads).filter(pad=>pair.onSheet(pad));
  if (!pads.length || pads.length>8192) throw Error("Expected 1–8192 mapped board pads");
  const axis = (key:"x"|"y",span:number) => {
    const points = pads.map(pad=>pad.centre[key]);
    const min = Math.min(...points), range = Math.max(...points)-min;
    return (p:number) => 60+span*(range ? (p-min)/range : .5);
  };
  const x=axis("x",520), y=axis("y",280);
  const nets = new Map<ObjectId,Net>();
  for (const {id,name} of sheet.nets) {
    // Drawing requires a layer slot. The structured illustration hides the
    // layer controls and draws only logical guides, never physical copper.
    nets.set(id,{id,name,layer:"F.Cu",pins:[]});
    lands.set(id,[]);
  }
  for (const part of sheet.parts) for (const pin of part.pins) {
    const points = pair.onBoard(pin).map(pad=>{
      // The mapper has verified the actual assigned net (including local slash).
      physical.set(pin.net,pad.net);
      logical.set(pad.net,pin.net);
      const land = {pad,id:pad.id!,terminal:pin.id,label:part.ref+"."+pin.number,
        x:x(pad.centre.x),y:y(pad.centre.y)};
      byPad.set(land.id,land);
      return land;
    });
    if (!points[0]) throw Error("Missing electrical pad");
    nets.get(pin.net)!.pins.push(points[0]);
    lands.get(pin.net)!.push(...points);
  }
  const data = {title,nets:[...nets.values()]};
  return {data,sheet,lands,byPad,physical,logical,pair,comparison};
}

// The file chooser authorizes exactly one group. No board or schematic is
// borrowed from the independent Copper or 3D inspectors.
async function readGroup(ticket:Request, files:readonly File[]) {
  const pcb=files.find(file=>file.name.endsWith(".kicad_pcb"));
  const name=pcb?.name.slice(0,-".kicad_pcb".length);
  const circuit=files.find(file=>file.name===name+".json");
  const schematic=files.find(file=>file.name===name+".kicad_sch");
  const netlist=files.find(file=>file.name===name+".net");
  if (!pcb || !name || !(circuit ? files.length===2 : files.length===3 && schematic && netlist)) {
    if (pcb && name && schematic && !netlist &&
        (files.length===2 || (files.length===3 && files.some(file=>file.name.endsWith(".net")))))
      throw Error("Missing "+name+".net. Select the board and single schematic sheet together with the "+
        "KiCad vE S-expression netlist exported from the same revision. This export supplies the pin connections.");
    if (pcb && name && schematic && files.length>=3 && files.length<=18) {
      // The helper can also report "netlist" for multiple exports. Exclude
      // ambiguous groups and receipts before translating either diagnostic.
      const {code}=preflightHierarchy(files);
      const expected=name+".net";
      const exports=files.filter(file=>file.name.endsWith(".net"));
      const sheets=files.filter(file=>file.name.endsWith(".kicad_sch"));
      if ((code==="viewer.hierarchy.netlist" || code==="viewer.hierarchy.evidence") &&
          sheets.length>=2 && exports.length<=1 && files.length===1+sheets.length+exports.length &&
          (!exports.length || netlist || exports[0]!.name.toLowerCase()!==expected.toLowerCase())) {
        if (code==="viewer.hierarchy.netlist")
          throw Error("Missing "+expected+". A single-sheet import requires a KiCad vE S-expression netlist "+
            "exported from the same revision. This viewer cannot open multiple schematic sheets. "+
            "You can inspect the PCB separately in Copper.");
        throw Error("This viewer supports one schematic sheet per import. Selecting a matching .net file "+
          "does not enable multi-sheet import. You can inspect the PCB separately in Copper.");
      }
    }
    throw Error("Choose matching .kicad_pcb and either .json or .kicad_sch + .net");
  }
  if (files.some(file=>file.size>16*1024*1024)) throw Error("Preview limit is 16 MiB per file");
  const bytes = async (file:File) => new Uint8Array(await file.arrayBuffer());
  const inputs = new Map([[pcb.name,await bytes(pcb)]]);
  if (schematic) inputs.set(schematic.name,await bytes(schematic));
  const result = await importProject(ticket,name,inputs);
  if (!result.ok) throw Error(result.diagnostics[0].message);
  const project = result.snapshot.data;
  if (!project.board) throw Error("Missing project board");
  const origins = [...result.snapshot.origins];
  let sheet:CircuitSheet;
  if (circuit) {
    const design = await readCircuit(ticket,await bytes(circuit));
    if (!design.ok) throw Error(design.diagnostics[0].message);
    origins.push(...design.snapshot.origins);
    sheet = generated(design.snapshot.data);
  } else {
    const data = await bytes(netlist!);
    origins.push({source:sourceId("netlist"),hash:await sha256(data),format:"netlist",formatVersion:"E"});
    sheet = imported(project,data);
  }
  const accepted = await revision(ticket,origins);
  // UUID-less pads get a source-span identity scoped strictly to this group.
  // Both projections use the same objects. Never use coordinates or labels.
  const board = {...project.board,footprints:project.board.footprints.map(fp=>({
    ...fp,pads:fp.pads.map(pad=>{
      if (pad.id) return pad;
      if (!pad.origin.span) throw Error("Missing pad identity");
      return {...pad,id:objectId("span:"+pad.origin.span[0])};
    }),
  }))};
  const projection = projectDrawing(name,sheet,board,!!circuit,accepted);
  const {data} = projection;
  let graph:Inspection|undefined, unavailable="";
  try {
    if (pcb.size>4*1024*1024) throw Error("Board exceeds 4 MiB");
    graph=inspectCopper(board,result.diagnostics,project.documents.get(pcb.name));
  } catch (error) {
    unavailable=error instanceof Error ? error.message : "Cannot inspect copper";
  }
  bindings.set(data,{...projection,ticket,revision:accepted,filename:pcb.name,
    pcb:new Blob([inputs.get(pcb.name)!]),graph,unavailable});
  return {ok:true as const,diagnostics:result.diagnostics,snapshot:{
    contractVersion:1 as const,origins,revision:accepted,data,
  }};
}

export function circuitProject(files:readonly File[]):Project {
  const stem=files.find(file=>file.name.endsWith(".json"))?.name.slice(0,-5);
  const id = projectId(stem && /^[a-z][a-z0-9-]{0,31}$/.test(stem) ? stem : "schematic");
  return {id, async read(ticket) {
    try {
      return await readGroup(ticket,files);
    } catch (error) {
      return {ok:false,request:ticket,diagnostics:[{code:"viewer.circuit",severity:"error",
        message:error instanceof Error ? error.message : "Cannot inspect circuit files"}]};
    }
  }};
}
