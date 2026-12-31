import { inspectCopper, type Copper, type Inspection } from "../../../../../packages/connectivity/index.ts";
import { projectId, request } from "../../../../../packages/contracts/index.ts";
import { importProject } from "../../../../../packages/kicad/index.ts";
import { drawing, groupColor, label, location } from "./drawing.ts";
import { demo } from "./example.ts";
import { editRoute, exampleBoard, retain } from "./routing.ts";
import { style } from "./style.ts";

function button(text:string, action:()=>void, pressed?:boolean) {
  const b = document.createElement("button");
  b.textContent = b.title = text;
  b.onclick = action;
  if (pressed!==undefined) b.setAttribute("aria-pressed",String(pressed));
  return b;
}
function line(text:string,tag="div",cls="") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}

type ProjectCopper = {
  graph:Inspection|undefined;
  status:string;
  selection:()=>{net:string|undefined; pads:readonly string[]};
  select:(net:string,pad?:string)=>void;
};

export function openCopper(onProbe?: (item:Copper)=>void, project?:ProjectCopper, fallback?:()=>HTMLElement|SVGElement) {
  if (document.querySelector("dialog.copper[open]")) return;
  const opener = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "copper";
  dialog.setAttribute("aria-label","Copper inspector");
  dialog.innerHTML = `<style>${style}</style>
    <div class="bar"><strong>Copper</strong><button class="open">Open PCB</button>
      <input type="file" accept=".kicad_pcb" hidden><button class="example">Example</button>
      <button class="practice" title="Route the parallel RC example">Route RC</button>
      <button class="project" hidden>Project PCB</button><button class="refresh">Refresh</button><button class="close">Close</button></div>
    <div class="layout">
      <section class="nets" aria-label="Assigned nets">
        <input type="search" placeholder="Net, part, pin" aria-label="Net, part, pin" autofocus>
        <div class="stack"></div>
      </section>
      <div class="scene">
        <div class="bar" role="group" aria-label="Copper controls"></div>
        <div class="stage">
          <svg tabindex="0" role="img" aria-label="Copper drawing. Arrow keys pan, plus and minus zoom. Shift+F10 opens actions for the selected or first visible active object."></svg>
          <p></p>
        </div>
      </div>
      <section class="editor" aria-label="Route copper" hidden></section>
      <section class="details" aria-label="Connectivity"></section>
    </div>
    <div class="status" role="status">
      <strong hidden></strong>
      <div class="report"><span></span><small></small></div>
    </div>
    <div class="popup" role="menu" hidden></div>`;
  const get = <T extends HTMLElement = HTMLElement>(s:string) => dialog.querySelector<T>(s)!;
  const picker = get<HTMLInputElement>('input[type="file"]');
  const back = get<HTMLButtonElement>(".project");
  const refresh = get<HTMLButtonElement>(".refresh");
  const search = get<HTMLInputElement>('input[type="search"]');
  const svg = dialog.querySelector("svg")!;
  const view = drawing(svg);
  const list = get(".nets .stack"), details = get(".details"), controls = get(".scene .bar");
  const status = get(".status span"), note = get(".status small"), message = get(".stage p");
  const restriction = get(".status strong"), report = get(".status .report");
  const inspectionOnly = "Inspection only · no generation receipt";
  const popup = get(".popup");
  let graph: Inspection | undefined, epoch = 0, selected = "", net = "", from = "", to = "", cut = "";
  let source: File | undefined;
  let independent=false;
  let isolated = false, pathOnly = false;
  const hidden = new Set<string>();
  const panel=get(".editor");
  let generated: Awaited<ReturnType<typeof exampleBoard>>|undefined;
  let edit:ReturnType<typeof editRoute>|undefined;
  const fit=()=>{ if (graph) view.fit(graph.items,generated?.previous.layout); };
  function repaint() {
    const pads=generated && graph ? graph.items.filter(i=>i.kind==="pad" &&
      (!(isolated || pathOnly) || i.net===net)) : [];
    view.annotate(generated?.previous.layout,pads,hidden,edit);
  }
  function stop() {
    edit?.close();
    edit=undefined;
    panel.hidden=true;
    details.hidden=false;
  }
  let routeFocus:string|undefined;
  function cancel() {
    stop();
    render();
    const prior = routeFocus && [...dialog.querySelectorAll("button")].find(b=>b.title===routeFocus);
    (prior || svg).focus();
  }
  function destination(pad:Copper) {
    if (!generated || cut || pad.kind!=="pad" || !pad.layers.includes("F.Cu")) return;
    const n=graph?.nets.get(pad.net);
    if (!n || !n.pads.includes(pad) || n.pads.length!==2 || n.groups.length!==2) return;
    return n.pads.find(p=>p!==pad && p.layers.includes("F.Cu"));
  }
  function begin(pad:Copper) {
    const end=destination(pad), owner=generated;
    if (!end || !owner || !dialog.open) return;
    const anchor=document.activeElement;
    routeFocus=anchor instanceof HTMLButtonElement && (list.contains(anchor) || details.contains(anchor))
      ? anchor.title : undefined;
    choose(pad.net);
    from=selected=pad.id;
    to=end.id;
    isolated=false;
    hidden.delete("F.Cu");
    edit=editRoute(panel,owner.previous,pad,end,repaint,candidate=>{
      if (!dialog.open || owner!==generated || !edit) return;
      const next=retain(owner.previous.circuit,candidate);
      const updated=inspectCopper(next.board);
      stop();
      dismiss(false);
      generated=next;
      graph=updated;
      status.textContent=revisionStatus();
      render();
      svg.focus();
    },cancel);
    details.hidden=true;
    panel.hidden=false;
    panel.scrollTop=0;
    onProbe?.(pad);
    render();
    svg.focus();
  }
  function revisionStatus() {
    return "Parallel RC · revision "+generated!.previous.receipt.revision.sequence+" · in memory only";
  }
  function activePad() {
    const pads=graph?.nets.get(net)?.pads;
    return pads?.find(i=>i.id===selected)??pads?.find(i=>i.id===from);
  }
  let returnTo: HTMLElement | SVGElement = svg;

  function dismiss(restore=true) {
    if (popup.hidden) return;
    popup.hidden = true;
    popup.replaceChildren();
    if (restore) (returnTo.isConnected?returnTo:svg).focus();
  }
  function menu(i:Copper, anchor:HTMLElement|SVGElement, x:number, y:number) {
    if (!graph?.nets.get(i.net)?.items.includes(i) || i.id===cut) return;
    const owner = graph;
    returnTo = anchor;
    const entry = (text:string,action:()=>void) => {
      const b = button(text,()=>{
        if (graph!==owner || popup.hidden || !popup.contains(b)) return;
        dismiss();
        action();
      });
      b.role = "menuitem";
      return b;
    };
    popup.replaceChildren(entry("Inspect net",()=>select(i)),entry("Isolate net",()=>{
      isolated = true;
      select(i);
    }));
    if (edit && i===edit.to) popup.append(entry("Preview to pad",()=>edit?.pick(i)));
    if (destination(i)) popup.append(entry("Route from pad",()=>begin(i)));
    if (i.kind==="pad") popup.append(entry("Trace from pad",()=>select(i,true)));
    else if (i.kind!=="pour") popup.append(cut ?
      entry("Restore previous cut",()=>toggleCut("")) :
      entry("Simulate cut",()=>{ if (net!==i.net) choose(i.net); toggleCut(i.id); }));
    popup.hidden = false;
    popup.style.left = Math.max(4,Math.min(x,innerWidth-Math.ceil(popup.getBoundingClientRect().width)-4))+"px";
    popup.style.top = Math.max(4,Math.min(y,innerHeight-Math.ceil(popup.getBoundingClientRect().height)-4))+"px";
    popup.querySelector("button")!.focus();
  }
  function bindContext(b:HTMLButtonElement,i:Copper) {
    b.oncontextmenu = event => {
      event.preventDefault();
      menu(i,b,event.clientX,event.clientY);
    };
    b.onkeydown = event => {
      if (event.key!=="ContextMenu" && !(event.key==="F10" && event.shiftKey)) return;
      event.preventDefault();
      const rect = b.getBoundingClientRect();
      menu(i,b,rect.left,rect.bottom);
    };
  }

  function choose(name:string) {
    stop();
    const pads = graph!.nets.get(name)!.pads;
    net = name;
    from = pads[0]?.id??"";
    to = pads[1]?.id??"";
    selected = "";
    pathOnly = false;
  }
  function probe(i:Copper) {
    if (!dialog.open) return;
    if (graph===project?.graph) project?.select(i.net,i.kind==="pad"?i.id:undefined);
    onProbe?.(i);
  }
  function select(i:Copper,start=false,locate=false) {
    stop();
    if (net!==i.net) choose(i.net);
    if (start) {
      if (to===i.id) to = from;
      from = i.id;
    }
    pathOnly = false;
    selected = i.id;
    probe(i);
    if (locate) view.locate(i);
    for (const layer of i.layers) hidden.delete(layer);
    render();
  }
  function toggleCut(id:string) {
    if (id && cut) return;
    stop();
    cut = id;
    selected = "";
    pathOnly = false;
    render();
  }
  function filter() {
    list.replaceChildren();
    if (!graph) return;
    for (const n of graph.search(search.value)) {
      const term = search.value.trim().toLowerCase();
      const matches = term ? n.pads.filter(p=>label(p).toLowerCase()===term) : [];
      const direct = matches.length===1 ? matches[0] : undefined;
      const open = n.items.some(i=>i.id===cut) ? n.simulate([cut]).groups.length>1 : n.groups.length>1;
      const state = graph.limited.has(n.name)?"Partial · ":open?"Open · ":"";
      const b = button(state+n.name+" · "+n.pads.length,()=>{
        if (direct) select(direct,false,true);
        else {
          choose(n.name);
          if (dialog.open && graph===project?.graph) project?.select(n.name);
          render();
        }
      },n.name===net);
      const context = direct??n.pads[0]??n.items.find(i=>i.id!==cut);
      if (context) bindContext(b,context);
      list.append(b);
    }
    if (!list.childElementCount) list.append(line("No matching nets","small"));
  }
  function render() {
    if (!graph) return;
    const active = document.activeElement;
    const wasCutAction = active===details.querySelector(".cut-action") && !!active;
    const focused = active && dialog.contains(active) && active!==search && active!==svg ?
      active.getAttribute("aria-label")??active.getAttribute("title") : null;
    // Rebuilding controls can drop focus even when there is no net to inspect.
    renderBoard(graph);
    if (focused && !active?.isConnected) {
      const replacement = [...dialog.querySelectorAll<HTMLElement>("button:enabled,select:enabled")].find(b=>
        (b.getAttribute("aria-label")??b.title)===focused);
      const cutButton = wasCutAction ? details.querySelector<HTMLButtonElement>(".cut-action") : null;
      (replacement??cutButton)?.focus({preventScroll:true});
    }
    keepFocus();
  }
  function keepFocus() {
    if (dialog.open && !dialog.contains(document.activeElement)) svg.focus({preventScroll:true});
  }
  function renderBoard(graph:Inspection) {
    const base = graph.nets.get(net);
    const removed = graph.items.find(i=>i.id===cut);
    const current = removed?.net===net ? base?.simulate([cut]) : base;
    const path = current?.path(from,to);
    const route = pathOnly && path && from!==to ? new Set(path.items.map(item=>item.id)) : undefined;
    filter();
    const groups = new Map<string,number>();
    if (current && current.groups.length>1) {
      let group = 0;
      for (const island of current.islands) {
        if (!island.some(i=>i.kind==="pad")) continue;
        group++;
        for (const i of island) groups.set(i.id,group);
      }
    }
    const related=graph===project?.graph && !selected && project.selection().net===net
      ? project.selection().pads : [];
    view.paint(graph.items,hidden,net,route,isolated,selected,cut,groups,(i,e)=>{
      if (e) menu(i,svg,e.clientX,e.clientY);
      else if (edit) edit.pick(i);
      else select(i);
    },related);
    repaint();
    const isolate = button("Isolate",()=>{ isolated=!isolated; render(); },isolated);
    isolate.disabled = !current || !!edit;
    get(".scene .legend")?.remove();
    controls.replaceChildren(isolate,button("−",()=>view.scale(.8)),button("Fit",fit),
      button("+",()=>view.scale(1.25)),...graph.layers.map(layer=>{
        const b = button(layer,()=>{
          if (hidden.has(layer)) hidden.delete(layer); else hidden.add(layer);
          render();
        },!hidden.has(layer));
        b.dataset.layer = layer;
        return b;
      }));
    details.replaceChildren();
    const empty = !graph.items.length;
    message.hidden = !empty && hidden.size!==graph.layers.length;
    message.textContent = empty ? (graph.omittedCopper?"Copper polygons omitted · no supported copper":"No supported copper")
      : "Show a copper layer to inspect the board";
    // Keep the omission in view even when the filename fills the scrollable report.
    restriction.textContent = inspectionOnly+(graph.omittedCopper?" · Copper polygons omitted":"");
    note.textContent = [...(removed?["Simulated cut on "+removed.net+" · source unchanged"]:[]),
      ...graph.warnings,"Same-net geometry only"].join(" · ");
    if (edit) {
      note.textContent="P preview · V via · Ctrl/⌘ Z undo · Esc cancel"+(hidden.size?" · Hidden layers excluded from drawing":"");
      return;
    }
    if (!current) return;
    if (groups.size) {
      const legend = line("","div","legend");
      for (const [index,pads] of current.groups.entries()) {
        const key = line("● Group "+(index+1)+" · "+pads.length,"small");
        key.style.color = groupColor(index+1);
        legend.append(key);
      }
      get(".stage").append(legend);
    }
    const summary = line("","div","stack"), trace = line("","div","stack split");
    const count = current.groups.length;
    const limited = graph.limited.has(net);
    const state = limited?"Incomplete geometry":current.pads.length<2?"Fewer than two pads":
      count>1?"Open · "+count+" pad groups":"Connected in model";
    const plural = (n:number,word:string)=>n+" "+word+(n===1?"":"s");
    summary.append(line(net,"h3"),line(state,"strong",limited || count!==1?"warn":"ok"),
      line(plural(current.pads.length,"pad")+" · "+plural(current.terminals.size,"pin")+" · "+plural(current.islands.length,"copper island"),"small"),
      line(plural(current.items.filter(i=>i.kind==="via").length,"via")+" · "+
        (current.items.reduce((v,i)=>v+(i.length??0),0)/1e6).toFixed(2)+" mm of tracks","small"));
    const target = current.items.find(i=>i.id===selected);
    if (target) summary.append(line(location(target),"small","ok"));
    if (target?.terminal) {
      const siblings = current.terminals.get(target.terminal)!;
      summary.append(line((target.value||"Component")+" · "+label(target)+" · "+
        plural(siblings.length,"physical pad"),"small"));
    }
    if (removed) summary.append(button("Restore "+removed.kind,()=>toggleCut("")));
    else {
      const candidates = current.items.filter(i=>["via","track","arc"].includes(i.kind));
      if (candidates.length) {
        const choices = document.createElement("select");
        choices.setAttribute("aria-label","Cut target");
        for (const i of candidates.sort((a,b)=>Number(b.kind==="via")-Number(a.kind==="via")))
          choices.add(new Option(location(i),i.id,false,i.id===selected));
        choices.onchange = ()=>select(current.items.find(i=>i.id===choices.value)!);
        summary.append(choices,button("Simulate cut",()=>toggleCut(choices.value)));
      }
    }
    summary.querySelector("button")?.classList.add("cut-action");
    const startPad=activePad();
    if (startPad && destination(startPad)) {
      const start=button("Route from pad",()=>begin(startPad));
      start.setAttribute("aria-keyshortcuts","R");
      summary.append(start,line("R on the drawing starts at "+label(startPad),"small"));
    }
    details.append(summary);
    if (current.pads.length>=2) {
      const endpoint = (first:boolean) => {
        const name = first?"From pad":"To pad";
        const field = document.createElement("label"), select = document.createElement("select");
        select.setAttribute("aria-label",name);
        for (const p of current.pads) {
          const suffix = (current.terminals.get(p.terminal!)?.length??0)>1?" · "+p.id:"";
          select.add(new Option(location(p)+suffix,p.id,false,p.id===(first?from:to)));
        }
        select.onchange = ()=>{
          if (first) from = select.value; else to = select.value;
          selected = select.value; pathOnly = true;
          const pad = current.pads.find(p=>p.id===selected)!;
          for (const layer of pad.layers) hidden.delete(layer);
          probe(pad);
          render();
        };
        field.append(name,select);
        return field;
      };
      trace.append(endpoint(true),endpoint(false));
      if (path && from!==to) {
        trace.append(button("Highlight path",()=>{pathOnly=!pathOnly;render();},!!route),
          line("≈ "+path.trackMm.toFixed(2)+" mm of full track segments. Excludes pours and barrels. Not electrical length.","small"));
        const steps = line("","ol");
        for (const i of path.items) steps.append(line(label(i)+" · "+i.layers.join(" / "),"li"));
        trace.append(steps);
      } else trace.append(line(from===to?"Choose distinct pads":limited?
        "Path unknown · incomplete geometry":"No copper path in model","strong","warn"));
      details.append(trace);
    }
    const pins = line("","div","stack split");
    pins.append(line("Locate physical pads","h2"));
    for (const [k,group] of current.groups.entries()) {
      if (count>1) {
        const key = line("Group "+(k+1),"small");
        key.style.color = groupColor(k+1);
        pins.append(key);
      }
      for (const i of group) {
        const duplicate = (current.terminals.get(i.terminal!)?.length??0)>1;
        const b = button(duplicate?location(i):label(i)+" · "+i.layers.join(" / "),
          ()=>select(i,false,true),selected===i.id || related.includes(i.id));
        b.title = location(i)+" · "+i.id;
        bindContext(b,i);
        pins.append(b);
      }
    }
    details.append(pins);
  }

  async function load(file?:File, reloading=false, practice=false, bound=false) {
    if (!dialog.open) return;
    independent=!bound;
    back.hidden=!project || bound;
    stop();
    generated=undefined;
    repaint();
    const ticket = request(projectId("copper"),++epoch,0);
    dismiss(false);
    report.scrollTop = 0;
    if (!reloading) {
      restriction.hidden = true;
      restriction.textContent = inspectionOnly;
      details.scrollTop = 0;
      report.removeAttribute("tabindex");
      source = file;
      graph = undefined;
      search.value = net = cut = selected = "";
      isolated = pathOnly = false;
      hidden.clear();
      get(".scene .legend")?.remove();
      list.replaceChildren(); details.replaceChildren(); controls.replaceChildren(); svg.replaceChildren();
      note.textContent = ""; message.hidden = true;
    }
    refresh.disabled = !file;
    keepFocus();
    status.textContent = reloading?"Refreshing…":"Loading…";
    try {
      if (bound && project) {
        graph=project.graph;
        restriction.hidden=false;
        report.tabIndex=0;
        status.textContent=project.status;
        if (!graph) {
          message.hidden=false;
          message.textContent="Project copper unavailable · See Checks";
          return;
        }
        const {net:name,pads}=project.selection();
        const group=name && graph.nets.get(name);
        if (group) {
          choose(group.name);
          if (pads.length===1 && group.pads.some(i=>i.id===pads[0])) selected=pads[0]!;
        }
        fit();
        render();
        return;
      }
      if (file && file.size>4*1024*1024) throw Error("Board exceeds 4 MiB");
      if (practice) {
        const board=await exampleBoard(ticket.epoch);
        if (ticket.epoch!==epoch || !dialog.open) return;
        graph=inspectCopper(board.board);
        generated=board;
        status.textContent=revisionStatus();
        fit();
        begin(graph.nets.get("/SIGNAL")!.pads.find(p=>label(p)==="R8.2")!);
        return;
      }
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(demo);
      const result = await importProject(ticket,"board",new Map([["board.kicad_pcb",bytes]]));
      if (ticket.epoch!==epoch || !dialog.open) return;
      if (!result.ok) throw Error(result.diagnostics[0].message);
      const board = result.snapshot.data.board!;
      const next = inspectCopper(board,result.diagnostics,result.snapshot.data.documents.get("board.kicad_pcb"));
      // A user can open an action on the old drawing while this read is pending.
      const menuFocused = popup.contains(document.activeElement);
      dismiss(false);
      if (menuFocused) svg.focus();
      const previous = graph;
      graph = next;
      let notice = "";
      if (previous) {
        const survive = (id:string)=>next.items.find(i=>i.id===id && i.source===id);
        const survivor = survive(selected);
        const target = survivor?.net ? survivor : undefined;
        const oldName = net;
        const removed = selected && !target;
        const changed = target?.net || (next.nets.has(net)?net:"");
        const oldFrom = from, oldTo = to;
        const keepPath = pathOnly;
        if (changed) {
          choose(changed);
          if (!removed && survive(oldFrom)?.net===changed && survive(oldTo)?.net===changed) {
            from = oldFrom; to = oldTo; pathOnly = keepPath;
          }
          selected = target?.id??"";
        } else {
          net = selected = from = to = "";
          isolated = pathOnly = false;
        }
        if (removed || (oldName && !changed)) notice = "Selection removed · ";
        if (cut) notice += "Simulation cleared · ";
        cut = "";
        for (const layer of hidden) if (!next.layers.includes(layer)) hidden.delete(layer);
      } else {
        const first = next.nets.keys().next().value;
        if (first) choose(first);
        view.fit(next.items);
      }
      // Keep the restriction visible above diagnostics for imports and Synth breakout.
      restriction.hidden = false;
      report.tabIndex = 0;
      status.textContent = notice+(file?.name??"Synth breakout · example")+" · "+graph.nets.size+" assigned nets";
      render();
    } catch (e) {
      if (ticket.epoch!==epoch || !dialog.open) return;
      status.textContent = (graph?"Stale · ":"Invalid · ")+(e instanceof Error?e.message:"Read failed");
    }
  }
  back.onclick = ()=>{ search.focus(); void load(undefined,false,false,true); };
  get(".open").onclick = ()=>picker.click();
  picker.onchange = ()=>{
    const file = picker.files?.[0];
    picker.value = "";
    if (file) void load(file);
  };
  refresh.onclick = ()=>void load(source,true);
  get(".practice").onclick = ()=>void load(undefined,false,true);
  get(".example").onclick = ()=>void load();
  get(".close").onclick = ()=>dialog.close();
  search.oninput = filter;
  dialog.onpointerdown = e=>{ if (!popup.contains(e.target as Node)) dismiss(false); };
  dialog.onkeydown = e=>{
    e.stopPropagation();
    if (e.isComposing || e.altKey) return;
    if (popup.hidden && edit && e.key==="Escape") {
      e.preventDefault();
      cancel();
      return;
    }
    if (popup.hidden && !(e.target instanceof HTMLInputElement) && edit?.key(e)) {
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey) return;
    if (!popup.hidden) {
      if (e.key==="Escape" || e.key==="Tab") { e.preventDefault(); dismiss(); }
      else if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
        e.preventDefault();
        const options = [...popup.querySelectorAll("button")];
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key==="Home"?0:e.key==="End"?-1:index+(e.key==="ArrowDown"?1:-1);
        options[(next+options.length)%options.length]!.focus();
      }
      return;
    }
    if (e.target===svg && (e.key==="ContextMenu" || (e.shiftKey && e.key==="F10"))) {
      e.preventDefault();
      const target = view.target();
      if (target) {
        const box = target.node.getBoundingClientRect();
        menu(target.item,svg,box.x+box.width/2,box.y+box.height/2);
      }
      return;
    }
    if (e.target===search) {
      if (e.key==="Enter") list.querySelector("button")?.click();
      if (e.key==="Escape" && search.value) { e.preventDefault(); search.value=""; filter(); }
      return;
    }
    if (e.target instanceof HTMLInputElement) return;
    if (e.target===svg && !edit && e.key.toLowerCase()==="r") {
      const start=activePad();
      if (start) begin(start);
    }
    if (e.key==="/") { e.preventDefault(); search.focus(); }
    if (e.key==="+" || e.key==="=" || e.key==="-") view.scale(e.key==="-"?.8:1.25);
    if (e.key==="0") fit();
  };
  const resize = ()=>dismiss();
  window.addEventListener("resize",resize);
  dialog.onclose = ()=>{
    epoch++;
    stop();
    window.removeEventListener("resize",resize);
    dialog.remove();
    if (document.querySelector("dialog[open]")) return;
    if ((opener instanceof HTMLElement || opener instanceof SVGElement) && opener.isConnected) opener.focus();
    else fallback?.().focus({preventScroll:true});
  };
  document.body.append(dialog);
  dialog.showModal();
  if (project) void load(undefined,false,false,true);
  else {
    refresh.disabled=true;
    status.textContent="No project board · Open PCB, Example and Route RC are separate tools.";
    message.textContent="Open a PCB or choose an example";
  }
  return {
    dialog,
    offer(next?:ProjectCopper) {
      if (!dialog.open) return;
      project=next;
      if (independent) back.hidden=!project;
      else if (project) void load(undefined,false,false,true);
    },
  };
}
