import { signal } from "@takazudo/zfb/zudo-react";
import { mountClient } from "@takazudo/zfb/zudo-react/client";
import { projectId, type ObjectId } from "../../../packages/contracts/index.ts";
import { browserProject, Session, type Net, type Project } from "../../../packages/ui/project.ts";
import { openCopper } from "./features/copper/index.ts";
import { sceneView } from "./features/scene/index.ts";
import { renderCircuit, renderDrawing, type PageCursor } from "./features/schematic/index.ts";
import { bindingFor, circuitProject } from "./features/schematic/project.ts";
import { example } from "./demo.ts";

export function manual() {
const views = ["Board", "Schematic", "3D", "Checks"];
const status = signal("Loading…");
function Shell() {
  return <main>
    <header class="flex gap-control-gap">
      <button data-command="menu" aria-label="Application menu" aria-haspopup="menu">☰</button>
      <strong>Zudo PCB</strong><span id="title" />
      <button data-command="open">Open JSON</button>
      <input type="file" accept=".json" hidden id="file" />
      <input type="file" accept=".json,.kicad_pcb,.kicad_sch,.net" multiple hidden id="circuit-files" />
    </header>
    <nav aria-label="Views" class="flex gap-control-gap">
      {views.map(name => <button data-command={name}>{name}</button>)}
      <button data-command="Copper inspector" aria-haspopup="dialog" aria-label="Copper inspector"
        title="Inspect PCB copper (C)">Copper</button>
    </nav>
    <section id="workspace">
      <aside>
        <h2>Networks</h2>
        <input id="search" type="search" aria-label="Find net or pin" placeholder="Find net or pin   /" />
        <div id="nets" />
      </aside>
      <article>
        <div id="tools" class="flex gap-control-gap">
          <button data-command="F.Cu">F.Cu</button>
          <button data-command="B.Cu">B.Cu</button>
          <button data-command="isolate">Isolate</button>
          <button data-command="out" aria-label="Zoom out">−</button>
          <button data-command="fit" aria-label="Fit drawing">100%</button>
          <button data-command="in" aria-label="Zoom in">+</button>
        </div>
        <div id="stage" tabindex={0} aria-label="Drawing" />
      </article>
      <aside id="inspector"><h2>Inspector</h2><div id="summary" hidden /><div id="details" /></aside>
    </section>
    <footer class="flex gap-control-gap">
      <button data-command="refresh">Refresh</button>
      <output>{status}</output><small>Read only</small>
    </footer>
    <div id="popup" role="menu" aria-label="Actions" hidden />
    <dialog aria-label="Shortcuts">
      <h2>Shortcuts</h2>
      <p>1–4　Switch views</p><p>C　Copper inspector</p><p>/　Find a net or pin</p>
      <p>+ / −　Zoom　 ·　0　Fit</p><p>Drag or arrow keys　Pan drawing</p>
      <p>3D　Drag or arrows to orbit · Shift to pan · / to find PCB nets</p>
      <p>Open circuit files…　Choose a board with matching circuit JSON or schematic and .net export.</p>
      <p>Shift + F10　Net actions</p><p>Esc　Dismiss or clear selection</p>
      <button data-command="close">Close</button>
    </dialog>
  </main>;
}

mountClient(<Shell />, document.getElementById("viewer")!);
const el = (id: string) => document.getElementById(id)!;
const stage = el("stage"), popup = el("popup"), search = el("search") as HTMLInputElement;
const file = el("file") as HTMLInputElement;
const help = document.querySelector("dialog")!;
const session = new Session();
const binding = () => bindingFor(session.snapshot);
let cursor: PageCursor = {};
let manifest: string | undefined;
const preview = sceneView();
let view = views[0]!, isolated = false;
const hidden = new Set<string>();
const home = () => ({ x: 0, y: 0, zoom: 1 });
const cameras = new Map(views.map(name => [name, home()]));
const camera = () => cameras.get(view)!;
const nets = () => session.snapshot?.data.nets ?? [];
const current = () => nets().find(net => net.id === session.selected);
const command = (name: string) => document.querySelector<HTMLButtonElement>('[data-command="'+name+'"]')!;
function node(tag: string, text: string) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
type Circuit = NonNullable<ReturnType<typeof binding>>;
let contact:ObjectId|undefined, occurrence:string|undefined;
function select(id?:ObjectId,terminal?:ObjectId,land?:string) {
  session.selected=id;
  contact=cursor.contact=terminal;
  occurrence=land;
  if (terminal) cursor.anchor=terminal;
  cursor.revealSelection=true;
}
function linked(circuit:Circuit) {
  return session.current && binding()===circuit && circuit.comparison.state==="Matched";
}
function selection(circuit:Circuit) {
  const net=linked(circuit) && session.selected ? circuit.physical.get(session.selected) : undefined;
  const lands=net && session.selected && contact ? circuit.lands.get(session.selected)!.filter(
    p=>p.terminal===contact && (!occurrence || p.id===occurrence)) : [];
  const description=net ? [net,lands[0]?.label,lands.length>1?lands.length+" lands":""].filter(Boolean).join(" · ")
    : linked(circuit)?"":correspondence(circuit)+" · Cross-probe off";
  return {net,pads:lands.map(p=>p.id),markers:lands.map(p=>p.pad),description};
}
function fromBoard(circuit:Circuit,name:string,pad?:string) {
  if (!linked(circuit)) return;
  const id=circuit.logical.get(name);
  const land=pad && circuit.byPad.get(pad);
  if (!id || (pad && (!land || land.pad.net!==name))) return select();
  select(id,land ? land.terminal : undefined,pad);
}
function correspondence(circuit:Circuit) {
  const {state,conflicts,unknown}=circuit.comparison;
  if (conflicts.length) return "Mismatch · "+conflicts[0];
  return unknown.length ? "Unknown · "+unknown[0] : state+" pins, values and footprints";
}
function continuity(circuit:Circuit,name?:string) {
  const {graph,unavailable}=circuit;
  if (!graph) return "Unavailable · "+unavailable;
  const groups=name ? [graph.nets.get(name)] : [...graph.nets.values()];
  const split=groups.filter(n=>n && n.groups.length>1).map(n=>n!.name+" · "+n!.groups.length+" pad groups");
  const limited=groups.some(n=>!n || graph.limited.has(n.name) || n.pads.length<2);
  return [split.length?"Open "+split.join(", "):"",limited?"Incomplete geometry or fewer than two pads":""]
    .filter(Boolean).join(" · ") || (groups.length?"Connected in model":"Unknown");
}
function checks(circuit?:Circuit) {
  const report=node("section","");
  report.id="checks";
  report.tabIndex=0;
  report.setAttribute("aria-label","Project checks");
  const row=(heading:string,value:string)=>{
    report.append(node("h2",heading),node("p",value));
  };
  row("Read / freshness",session.status+" · File snapshot only. Freshness unknown.");
  row("Correspondence",circuit ? correspondence(circuit) : "Unknown · No project board");
  if (circuit) {
    const {conflicts,unknown}=circuit.comparison;
    for (const finding of [...conflicts,...unknown].slice(1)) report.append(node("p",finding));
    if (!linked(circuit)) report.append(node("p","Copper and 3D cross-probes off."));
  }
  row("Continuity",circuit ? continuity(circuit)+" · Same-net geometry only" : "Unknown · No project board");
  for (const warning of circuit?.graph?.warnings??[]) report.append(node("p",warning));
  row("External checks","Electrical and board checks have not run.");
  for (const d of session.diagnostics) report.append(node("p",d.code+" · "+d.message));
  return stage.append(report);
}
function sceneMode(project:boolean) {
  status.value=project ? session.status+" · Freshness unknown" : "Separate from JSON and Copper";
  document.querySelector("output")!.title=status.value;
  el("title").title=el("title").textContent=project ? binding()!.filename : "Independent PCB";
}
function netButton(net: Net) {
  const button = node("button", net.name);
  button.dataset.net = net.id;
  const lands = binding()?.lands.get(net.id);
  if (!lands) button.dataset.layer = net.layer;
  else {
    const query = search.value.trim().toLowerCase();
    const matches = new Set(lands.filter(p=>p.label.toLowerCase()===query).map(p=>p.terminal));
    if (matches.size===1) button.dataset.terminal = [...matches][0]!;
  }
  button.title = net.name;
  button.setAttribute("aria-pressed", String(net.id === session.selected));
  return button;
}
function list() {
  const query = search.value.trim().toLowerCase();
  const matches = nets().filter(net => [net.name, ...net.pins.map(pin => pin.label)]
    .some(text => text.toLowerCase().includes(query)));
  // Rank the unique logical terminal first for both the list and Enter.
  // Repeated physical lands of a single pin are counted only once.
  const exact = matches.flatMap(net => net.pins.filter(pin =>
    pin.label.toLowerCase()===query).map(()=>net));
  if (exact.length===1) matches.unshift(...matches.splice(matches.indexOf(exact[0]!),1));
  el("nets").replaceChildren(...matches.map(netButton));
  if (!matches.length) el("nets").append(node("p", query ? "No matches" : "No nets"));
}

function svg(tag: string, attrs: Record<string,string|number>, text = "") {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  element.textContent = text;
  return element;
}
function transform() {
  const { x, y, zoom } = camera();
  const drawing = stage.querySelector("svg");
  if (drawing) drawing.style.transform = "translate("+x+"px,"+y+"px) scale("+zoom+")";
  command("fit").textContent = Math.round(zoom*100) + "%";
}
// Keep guides clickable, with a single focusable owner per net.
const guideOwners = new WeakMap<Element,SVGElement>();
function draw() {
  const circuit=binding();
  const owner=circuit && {
    pcb:circuit.pcb,filename:circuit.filename,mode:sceneMode,
    selection:()=>selection(circuit),select:(name:string)=>fromBoard(circuit,name),
  };
  // A read that started before Open PCB may offer a return to the project,
  // but must not unmount a newer manual scene or cancel its in-flight read.
  if (view==="3D" && preview.manual) return preview.offer(owner);
  preview.detach();
  stage.replaceChildren();
  const board = view === "Board";
  stage.tabIndex=view==="Checks"?-1:0;
  el("tools").hidden = !board && view !== "Schematic";
  for (const layer of ["F.Cu","B.Cu"]) {
    command(layer).hidden = !board || !!circuit;
    command(layer).setAttribute("aria-pressed", String(!hidden.has(layer)));
  }
  command("isolate").disabled = !current();
  command("isolate").setAttribute("aria-pressed", String(isolated));
  if (view === "3D") return preview.mount(stage,owner,session.snapshot ? undefined : session.status);
  if (view === "Checks") return checks(circuit);
  if (!session.snapshot) return stage.append(node("p", session.status));
  if (!nets().length) return stage.append(node("p","Empty project · No nets to display"));
  if (!board) return stage.append(circuit
    ? renderCircuit(circuit.sheet,session.selected,isolated,cursor)
    : renderDrawing(nets(),session.selected,isolated));
  const sheet = svg("svg", { viewBox: "0 0 720 480", "aria-label": view });
  const frame = svg("g", { transform: "translate(40 40)" });
  sheet.append(frame);
  const boardFill = "#103936";
  frame.append(svg("rect", { width:640, height:400, rx:20, fill:boardFill, stroke:"#508880", "stroke-width":2 }));
  if (!circuit) for (const x of [30,610]) for (const y of [30,370])
    frame.append(svg("circle",{cx:x,cy:y,r:12,fill:"#101b26",stroke:"#70958d","stroke-width":5}));
  const dense = circuit && circuit.sheet.parts.length>12;
  // All projected guides must paint below every terminal, regardless of net order.
  const guides = svg("g",{"aria-hidden":"true"});
  if (circuit) frame.append(guides);
  let count = 0;
  nets().forEach(net => {
    const selected = session.selected === net.id;
    if ((isolated && !selected) || (!circuit && hidden.has(net.layer))) return;
    count++;
    const lands = circuit?.lands.get(net.id);
    const pins = lands ?? net.pins;
    const group = svg("g", { "data-net":net.id,
      "aria-label":net.name, "aria-pressed":String(selected), role:"button", tabindex:0 });
    if (circuit) group.style.setProperty("--layer","var(--accent)");
    else group.setAttribute("data-layer",net.layer);
    group.append(svg("title",{},net.name));
    const guide = svg("polyline", { points:pins.map(p => p.x+","+p.y).join(" "),
      fill:"none",stroke:"currentColor","stroke-width":dense?2:10,"stroke-linejoin":"round" });
    if (circuit) {
      guide.setAttribute("color",selected ? "#ffe477" : "var(--accent)");
      guide.setAttribute("cursor","pointer");
      guides.append(guide);
      guideOwners.set(guide,group);
    } else group.append(guide);
    for (const [index,pin] of pins.entries()) {
      const pad = svg("circle", { cx:pin.x, cy:pin.y, r:dense?3:16, fill:"#142330",
        stroke:"#edc383","stroke-width":dense?1:9 });
      const land=lands?.[index];
      if (land) {
        pad.dataset.terminal=land.terminal;
        pad.dataset.land=land.id;
        if (contact===land.terminal && (!occurrence || occurrence===land.id)) pad.dataset.probed="true";
      }
      pad.append(svg("title",{},pin.label));
      group.append(pad);
      if (!dense) {
        const label = svg("text",{ x:pin.x, y:pin.y-28,"text-anchor":"middle" },pin.label.slice(0,12));
        if (land) {
          label.dataset.terminal=land.terminal;
          label.dataset.land=land.id;
        }
        group.append(label);
      }
    }
    frame.append(group);
  });
  stage.append(count ? sheet : node("p","No visible nets · Check layers or isolation"));
  if (circuit && !dense && count) {
    // Cover only the guides. Measure mounted text in board units, then paint
    // beneath every pad without adding pointer targets or changing focus.
    const masks = svg("g",{"pointer-events":"none","aria-hidden":"true",fill:boardFill});
    for (const label of frame.querySelectorAll("text")) {
      const {x,y,width,height} = label.getBBox();
      masks.append(svg("rect",{x:x-3,y:y-2,width:width+6,height:height+4}));
    }
    guides.after(masks);
  }
}

function render() {
  const focus = document.activeElement;
  const id = focus?.getAttribute("data-net");
  const pageControl = focus && stage.contains(focus) && focus.matches("select,button")
    ? focus.getAttribute("aria-label") : null;
  const parent = focus && stage.contains(focus) ? stage : el("nets");
  const circuit = binding();
  // Only Session accepts a read. An equivalent refresh can reuse a page
  // anchor, but a new resource set must not inherit snapshot-local IDs.
  const next = session.snapshot?.revision.manifest;
  if (manifest !== next) {
    cursor = {};
    contact=occurrence=undefined;
    if (manifest && circuit) session.selected = undefined;
    manifest = next;
  }
  const net = current();
  if (!net) isolated = false;
  const scene = view === "3D";
  // A newly mounted manual board needs keyboard focus, a continuing one keeps its own.
  const continuingManual = scene && preview.manual;
  el("workspace").classList.toggle("scene", scene);
  command("open").hidden = scene;
  command("refresh").hidden = scene;
  status.value = session.status;
  document.querySelector("output")!.title = status.value;
  el("title").textContent = scene ? "Independent PCB" :
    (circuit && view==="Board" ? "Pad projection · " : "")+(session.snapshot?.data.title ?? "Snapshot");
  el("title").title = el("title").textContent!;
  if (scene) sceneMode(!!circuit && !continuingManual);
  for (const name of views) command(name).setAttribute("aria-pressed",String(name === view));
  list();
  draw();
  // Empty, loading and unavailable views also have a current camera.
  transform();
  const summary=el("summary");
  summary.hidden=!circuit;
  if (circuit) {
    const selected=net && circuit.physical.get(net.id);
    const pin=net && circuit.lands.get(net.id)?.find(p=>p.terminal===contact);
    summary.textContent=[pin?.label,correspondence(circuit),continuity(circuit,selected),"Freshness unknown","External checks not run",
      linked(circuit)?"":"Physical probes off"].filter(Boolean).join(" · ");
    summary.classList.toggle("warning",!linked(circuit));
  } else summary.textContent="";
  const details = el("details");
  details.replaceChildren();
  if (net) {
    details.append(node("h3", net.name),node("p",(circuit ? "Logical" : net.layer)+" · "+net.pins.length+" pins"),
      node("h2","Pin sequence"), ...net.pins.map(pin => node("div",pin.label)));
  } else details.append(node("p","Select a net to inspect its pins."));
  if (scene && !continuingManual) preview.focus();
  else if (pageControl) {
    const control = stage.querySelector<HTMLElement>('[aria-label="'+pageControl+'"]:enabled');
    (control ?? stage).focus({preventScroll:true});
  }
  else if (id) (parent.querySelector<HTMLElement>('[data-net="'+id+'"]') ?? stage).focus({preventScroll:true});
}
function open(project: Project) {
  cursor = {};
  contact=occurrence=undefined;
  manifest = undefined;
  search.value = "";
  hidden.clear();
  for (const name of views) cameras.set(name, home());
  void session.open(project);
}
const demo = browserProject(projectId("demo"), async () => new TextEncoder().encode(example).buffer);
file.onchange = () => {
  const source = file.files?.[0];
  file.value = "";
  if (source) open(browserProject(projectId("import"), async () => {
    if (source.size > 1024*1024) throw Error("Snapshot exceeds 1 MiB");
    return source.arrayBuffer();
  }));
};
const groupFiles = el("circuit-files") as HTMLInputElement;
groupFiles.onchange = () => {
  const files = Array.from(groupFiles.files ?? []);
  groupFiles.value = "";
  if (files.length) open(circuitProject(files));
};
search.oninput = list;

let opener: HTMLElement | SVGElement = stage;
let target: ObjectId | undefined;
let targetTerminal: ObjectId | undefined;
let targetLand:string|undefined;
let nested = false;
function dismiss(restore = true) {
  if (popup.hidden) return;
  popup.hidden = true;
  if (restore) (opener.isConnected ? opener : stage).focus();
}
function menu(anchor: HTMLElement | SVGElement, x: number, y: number, sub = false, terminal?:ObjectId, land?:string) {
  targetLand=land;
  targetTerminal = terminal ?? anchor.dataset.terminal as ObjectId | undefined;
  nested = sub;
  opener = anchor;
  target = anchor.dataset.net as ObjectId | undefined;
  const actions = sub ? views : target ? (binding()?.comparison.state==="Mismatch" ? ["Inspect net"] : ["Inspect net","Show on board","Show on schematic"]) :
    view === "3D" ? ["Switch view ›","Copper inspector",...(preview.available ? ["Open PCB"] : []),"Shortcuts"] :
    ["Switch view ›","Copper inspector","Open JSON","Open circuit files…","Load example","Refresh","Shortcuts"];
  popup.replaceChildren(...actions.map(action => {
    const button = node("button",action);
    button.dataset.command = action;
    button.setAttribute("role","menuitem");
    return button;
  }));
  popup.hidden = false;
  popup.style.left = Math.max(4,Math.min(x,innerWidth-popup.offsetWidth-4))+"px";
  popup.style.top = Math.max(4,Math.min(y,innerHeight-popup.offsetHeight-4))+"px";
  popup.querySelector("button")!.focus();
}
let copper:ReturnType<typeof openCopper>;
function projectCopper() {
  const circuit=binding();
  return circuit && {
    graph:circuit.graph,
    status:[circuit.filename,session.status,linked(circuit)?"Freshness unknown":correspondence(circuit)+" · Cross-probe off",
      circuit.unavailable].filter(Boolean).join(" · "),
    selection:()=>selection(circuit),
    select:(name:string,pad?:string)=>{
      if (!linked(circuit)) return;
      fromBoard(circuit,name,pad);
      if (view==="3D") preview.sync();
      else render();
    },
  };
}
function run(action: string, id?: ObjectId, terminal?: ObjectId, land?:string) {
  if (action === "Switch view ›") return menu(opener,popup.offsetLeft,popup.offsetTop,true);
  dismiss();
  if (id) {
    const net = nets().find(candidate => candidate.id === id);
    if (!net) return;
    select(net.id,terminal,land);
    // Explicit navigation reveals only the target layer. A view switch or
    // refresh alone must never override the user's layer choices.
    if (action === "Show on board" || (action === "Inspect net" && view === "Board"))
      hidden.delete(net.layer);
  }
  const leavingScene = view === "3D" && views.includes(action) && action !== view;
  if (views.includes(action)) {
    if (action!==view && binding()?.comparison.state==="Mismatch" &&
        (action==="Board" || action==="Schematic")) select();
    view = action;
  }
  switch (action) {
    case "menu": {
      const button = command(action), rect = button.getBoundingClientRect();
      return menu(button,rect.left,rect.bottom);
    }
    case "Copper inspector": {
      const circuit=binding();
      if (document.activeElement === document.body) command(action).focus();
      const anchor=document.activeElement;
      const netId=anchor?.getAttribute("data-net");
      const origin=netId && stage.contains(anchor) ? stage : netId && el("nets").contains(anchor) ? el("nets") : undefined;
      const handle=openCopper(item => {
        const { id, net, kind, ref, pin, layers } = item;
        el("viewer").dispatchEvent(new CustomEvent("copper-probe", {
          detail: { id, net, kind, ref, pin, layers: [...layers] },
        }));
      },projectCopper(),()=>{
        if (circuit && binding()===circuit && origin) {
          for (const item of origin.querySelectorAll<HTMLElement|SVGElement>("[data-net]"))
            if (item.dataset.net===netId) return item;
        }
        return command("Copper inspector");
      });
      if (handle) {
        copper=handle;
        handle.dialog.addEventListener("close",()=>{ if (copper===handle) copper=undefined; });
      }
      return;
    }
    case "Open PCB": return preview.open();
    case "Shortcuts": return help.showModal();
    case "close": return help.close();
    case "open": case "Open JSON": return file.click();
    case "Open circuit files…": return groupFiles.click();
    case "Load example": return open(demo);
    case "refresh": case "Refresh": return void session.refresh();
    case "Show on board": view = "Board"; break;
    case "Show on schematic": view = "Schematic"; break;
    case "clear": select(); break;
    case "isolate": isolated = !isolated; break;
    case "F.Cu": case "B.Cu": hidden.has(action) ? hidden.delete(action) : hidden.add(action); break;
    case "fit": cameras.set(view,home()); return transform();
    case "in": case "out":
      camera().zoom = Math.min(8,Math.max(.25,camera().zoom*(action === "in" ? 1.25 : .8)));
      return transform();
  }
  render();
  if (action==="Checks") el("checks").focus({preventScroll:true});
  else if (leavingScene) command(view).focus();
}

function terminalOf(event:Event):[ObjectId|undefined,string|undefined] {
  const data=(event.target as Element).closest<SVGElement>("[data-terminal],[data-contact]")?.dataset;
  return [(data?.terminal??data?.contact) as ObjectId|undefined,data?.land];
}
const item = (event: Event) => guideOwners.get(event.target as Element) ??
  (event.target as Element).closest<HTMLElement|SVGElement>("[data-net]");
document.addEventListener("pointerdown", event => {
  if (!popup.contains(event.target as Node)) dismiss(false);
});
document.addEventListener("click", event => {
  const button = (event.target as Element).closest("button");
  const net = item(event);
  if (button?.dataset.command === "Copper inspector" && !popup.contains(button)) button.focus();
  if (net) run("Inspect net", net.dataset.net as ObjectId, ...terminalOf(event));
  else if (button?.dataset.command) {
    if (popup.contains(button)) run(button.dataset.command,target,targetTerminal,targetLand);
    else run(button.dataset.command);
  }
});
document.addEventListener("contextmenu", event => {
  const net = item(event);
  if (!net) return;
  event.preventDefault();
  menu(net,event.clientX,event.clientY,false,...terminalOf(event));
});
window.addEventListener("resize", () => dismiss());
document.addEventListener("keydown", e => {
  if (document.querySelector("dialog[open]") || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
  if (!popup.hidden) {
    const entries = [...popup.querySelectorAll("button")];
    const index = entries.findIndex(b => b === document.activeElement);
    if (e.key === "Tab") return dismiss();
    if (["Escape","ArrowLeft"].includes(e.key)) {
      e.preventDefault();
      if (nested) menu(opener,popup.offsetLeft,popup.offsetTop);
      else dismiss();
    } else if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
      e.preventDefault();
      const next = e.key==="Home"?0:e.key==="End"?-1:index+(e.key==="ArrowDown"?1:-1);
      entries[(next+entries.length)%entries.length]!.focus();
    } else if (e.key==="ArrowRight" && !nested && !target && index===0) run("Switch view ›");
    return;
  }
  if (e.target === search) {
    if (e.key === "Enter") {
      e.preventDefault();
      el("nets").querySelector("button")?.click();
    }
    if (e.key === "Escape") { search.value = ""; list(); stage.focus(); }
    return;
  }
  if (view === "3D" && preview.handleKey(e)) return;
  if (e.key.toLowerCase() === "c" && !e.repeat) { e.preventDefault(); return run("Copper inspector"); }
  const net = item(e);
  if (net && ((e.shiftKey && e.key === "F10") || e.key==="ContextMenu")) {
    e.preventDefault();
    const rect = net.getBoundingClientRect();
    return menu(net,rect.left,rect.bottom);
  }
  if (net instanceof SVGElement && ["Enter"," "].includes(e.key)) {
    e.preventDefault();
    return run("Inspect net",net.dataset.net as ObjectId);
  }
  if (e.key === "/") { e.preventDefault(); return search.focus(); }
  const keys: Record<string,string> = {Escape:"clear","+":"in","=":"in","-":"out","0":"fit"};
  const action = keys[e.key] ?? views[Number(e.key)-1];
  if (action) run(action);
  if (view!=="Checks" && stage.contains(e.target as Node) && e.key.startsWith("Arrow")) {
    e.preventDefault();
    camera().x += e.key==="ArrowLeft"?-24:e.key==="ArrowRight"?24:0;
    camera().y += e.key==="ArrowUp"?-24:e.key==="ArrowDown"?24:0;
    transform();
  }
});
stage.onwheel = e => { if (view==="Checks") return; e.preventDefault(); run(e.deltaY<0?"in":"out"); };
stage.onpointerdown = e => {
  if (view==="Checks" || e.button || item(e)) return;
  stage.setPointerCapture(e.pointerId);
  const {x,y} = camera();
  stage.onpointermove = move => {
    camera().x = x+move.clientX-e.clientX;
    camera().y = y+move.clientY-e.clientY;
    transform();
  };
  stage.onlostpointercapture = () => { stage.onpointermove = null; };
};
session.changed = phase => {
  if (phase==="reading") {
    copper?.dialog.close();
    preview.reset();
  }
  dismiss();
  render();
  if (phase==="settled") copper?.offer(projectCopper());
};
open(demo);
}
