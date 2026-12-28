import { generateBoard, type Generation, type Layout, type Previous } from "../../../../../packages/board-generator/index.ts";
import parallel from "../../../../../packages/circuit/fixtures/parallel.json" with { type: "json" };
import type { Copper } from "../../../../../packages/connectivity/index.ts";
import { mmToNm, projectId, request } from "../../../../../packages/contracts/index.ts";
import { defaults, route, type Rules } from "../../../../../packages/router/index.ts";
import { startRoute } from "../../../../../packages/router/session.ts";
import { centre, label } from "./drawing.ts";

// The only entry point for editable data. Imported boards never acquire
// generation history, even when their references match this example.
export async function exampleBoard(epoch:number) {
  const circuit = new TextEncoder().encode(JSON.stringify(parallel));
  const layout: Layout = {
    version:1, outline:{start:["70","75"],end:["92","105"]},
    stackup:{layers:["F.Cu","B.Cu"],thickness:"1.2"},
    placements:[
      { component:"bleed",at:["81","82"],clockwise:0 },
      { component:"shunt",at:["81","97"],clockwise:180 },
    ],
    segments:[], vias:[],
  };
  const result = await generateBoard(request(projectId("parallel"),epoch,0),circuit,layout);
  if (!result.ok) throw Error(result.diagnostics[0].message);
  return retain(circuit,result.snapshot.data);
}

export function retain(circuit:Uint8Array, data:Generation) {
  const {layout,receipt,pcb,board} = data;
  const previous: Previous = {circuit,layout,receipt,pcb:new TextEncoder().encode(pcb.text)};
  return {previous,board};
}

type Proposal = Awaited<ReturnType<typeof route>>;
type XY = readonly [string,string];

// A gesture owns a fixed pair of physical terminals on the two-pad RC nets.
// Closing it invalidates pending work before a different board can be shown.
export function editRoute(panel:HTMLElement, previous:Previous, from:Copper, to:Copper,
    repaint:()=>void, accept:(candidate:Generation)=>void, cancel:()=>void) {
  const revision = previous.receipt.revision;
  const ticket = request(revision.project,revision.epoch,revision.sequence+1);
  const key = label(from), target = label(to);
  panel.innerHTML = `
    <div class="stack">
      <div class="route-pair"><strong></strong><button class="cancel">Cancel</button></div>
      <h3></h3>
      <div class="route-pair"><button class="preview">Preview</button><button class="auto">Auto all</button></div>
      <button class="accept" disabled>Accept in memory</button>
      <small role="status"></small>
    </div>
    <div class="stack">
      <strong class="layer"></strong>
      <div class="route-pair"><label>X · mm<input inputmode="decimal"></label><label>Y · mm<input inputmode="decimal"></label></div>
      <div class="route-pair"><button class="route-via" aria-pressed="false">Via</button><button class="bend">Add bend</button></div>
      <div class="route-pair"><button class="undo">Undo</button><button class="redo">Redo</button></div>
      <small>Click for a 0.5 mm orthogonal step. Drag to pan. Use two vias to return to front.</small>
      <details><summary>Rules · mm</summary><div class="route-pair"></div></details>
      <ol aria-label="Bends"></ol>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(s:string)=>panel.querySelector<T>(s)!;
  const button = (name:string)=>get<HTMLButtonElement>("."+name);
  const [x,y] = [get<HTMLInputElement>("input"),get<HTMLInputElement>("label + label input")];
  const feedback = get("small");
  const rules:Record<keyof Rules,string> = {...defaults};
  let gesture = startRoute(ticket,previous,key,rules);
  let result:Proposal|undefined, automatic:AbortController|undefined;
  let closed=false, serial=0, redo=0;
  const [sx,sy] = centre(from.shape);
  const origin:XY = [String(sx),String(sy)];
  const last = ()=>gesture.bends.at(-1)?.at ?? origin;
  get("strong").textContent = from.net;
  get("h3").textContent = key+" → "+target;
  function say(message:string, warning=false) {
    feedback.textContent = message;
    feedback.className = warning?"warn":result?"ok":"";
  }
  function update() {
    const bends = gesture.bends;
    const back = bends.filter(b=>b.via).length%2;
    get(".layer").textContent = (back?"B.Cu":"F.Cu")+" · "+bends.length+"/32 bends";
    get("ol").replaceChildren(...bends.map(b=>{
      const li = document.createElement("li");
      li.textContent = b.at.join(", ")+(b.via?" · via":"");
      return li;
    }));
    [x.value,y.value] = last();
    button("undo").disabled = !bends.length;
    button("redo").disabled = !redo;
    button("auto").disabled = !!bends.length;
    button("accept").disabled = !result;
    repaint();
  }
  function invalidate() {
    serial++;
    automatic?.abort();
    result=undefined;
    button("accept").disabled=true;
    say("Preview the path or auto-route all open nets.");
  }
  function add(at:XY) {
    if (closed) return;
    try {
      const [a,b] = last();
      if ((mmToNm(at[0])===mmToNm(a)) === (mmToNm(at[1])===mmToNm(b)))
        throw Error("Change exactly one coordinate for an orthogonal leg.");
      gesture.add({at,via:button("route-via").ariaPressed==="true"});
      redo=0;
      invalidate();
      update();
    } catch (error) {
      invalidate();
      say((error as Error).message,true);
      repaint();
    }
  }
  async function preview(all=false) {
    if (closed) return;
    invalidate();
    if (x.value!==last()[0] || y.value!==last()[1]) {
      say("Add the pending bend or restore the last coordinates.",true);
      repaint();
      return;
    }
    const id=serial;
    say("Checking connectivity and clearance…");
    repaint();
    try {
      let proposal:Proposal;
      if (all) {
        automatic = new AbortController();
        proposal = await route(ticket,previous,{signal:automatic.signal,rules});
      } else proposal = await gesture.preview(target);
      if (closed || serial!==id) return;
      result=proposal;
      const count=proposal.provenance.added.length;
      say("Preview · "+count+" new "+(count===1?"item":"items")+" · "+
        (proposal.incomplete.length?"Open "+proposal.incomplete.join(", "):"All nets connected in model"));
      button("accept").disabled=false;
      repaint();
    } catch (error) {
      if (!closed && serial===id) say((error as Error).message,true);
    }
  }
  function rule(name:keyof Rules,title:string) {
    const input=document.createElement("input"), field=document.createElement("label");
    input.inputMode="decimal";
    input.value=rules[name];
    input.oninput=()=>{
      if (closed) return;
      invalidate();
      rules[name]=input.value;
      const bends=gesture.bends;
      gesture.cancel();
      gesture=startRoute(ticket,previous,key,rules);
      for (const b of bends) gesture.add(b);
      redo=0;
      update();
    };
    field.append(title,input);
    get("details div").append(field);
  }
  rule("width","Width"); rule("clearance","Clearance"); rule("via","Via size"); rule("drill","Drill");
  button("preview").onclick=()=>void preview();
  button("auto").onclick=()=>void preview(true);
  button("cancel").onclick=cancel;
  button("accept").onclick=()=>{ if (!closed && result) accept(result.candidate); };
  button("route-via").title="Place a through-via at the next bend";
  button("route-via").onclick=()=>{
    const b=button("route-via");
    b.ariaPressed=String(b.ariaPressed!=="true");
  };
  button("bend").onclick=()=>add([x.value,y.value]);
  button("undo").onclick=()=>{ gesture.undo(); redo++; invalidate(); update(); };
  button("redo").onclick=()=>{ gesture.redo(); redo--; invalidate(); update(); };
  x.oninput=y.oninput=()=>{ invalidate(); repaint(); };
  x.onkeydown=y.onkeydown=e=>{
    if (e.key==="Enter") { e.preventDefault(); button("bend").click(); }
  };
  invalidate();
  update();
  return {
    from,to,
    get bends() { return gesture.bends; },
    get proposal() { return result?.candidate.layout; },
    point(px:number,py:number) {
      const a=Number(last()[0]), b=Number(last()[1]);
      const round=(n:number)=>String(Math.round(n*2)/2);
      add(Math.abs(px-a)>Math.abs(py-b)?[round(px),String(b)]:[String(a),round(py)]);
    },
    pick(item:Copper) {
      if (item.id===to.id) void preview();
      else {
        invalidate();
        say("Choose "+target+" to preview, or cancel to change net.",true);
        repaint();
      }
    },
    key(e:KeyboardEvent) {
      const key=e.key.toLowerCase();
      const command = e.ctrlKey || e.metaKey ? key==="z"?(e.shiftKey?"redo":"undo"):key==="y"?"redo":"" :
        key==="v"?"route-via":key==="p"?"preview":"";
      if (!command) return false;
      if (!e.repeat) button(command).click();
      return true;
    },
    close() {
      closed=true;
      automatic?.abort();
      gesture.cancel();
      panel.replaceChildren();
    },
  };
}
