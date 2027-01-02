import { sameRevision } from "../contracts/index.ts";
import type { InspectionBoard, InspectionView, XY } from "../project/inspection-types.ts";
import type { Options } from "./mount.ts";
import type { View } from "./inspector.ts";
import { drawing, layoutBoard, wireframe } from "./inspection-drawing.ts";

function node<K extends keyof HTMLElementTagNameMap>(tag:K,text="") {
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
function button(label:string,action:()=>void) {
  const el=node("button",label);
  el.type="button";
  el.onclick=action;
  return el;
}
const position=(p:XY)=>p.map(n=>n/1e6).join(", ")+" mm";
type Entry={id:string;label:string;description:string;links:Set<string>;marks:string[]};

// Reverse links are built from validated object IDs. A matching display label
// is never enough to relate physical pads, logical pins or net assignments.
function index(board:InspectionBoard) {
  const objects=new Map<string,Entry>();
  function add(id:string,label:string,description:string,marks=[id],links:string[]=[]) {
    const entry={id,label,description,marks,links:new Set<string>()};
    objects.set(id,entry);
    for (const link of links) if (link) {
      entry.links.add(link);
      objects.get(link)!.links.add(id);
    }
    return entry;
  }
  for (const n of board.nets) add(n.id,"Net "+n.name,"Board-local assignment",[]);
  const refs=new Map<string,string>();
  let holes=0;
  for (const f of board.footprints) {
    const label=f.mechanical?"Mount "+(++holes)+" · "+f.ref:f.ref;
    refs.set(f.id,label);
    add(f.id,label+" "+f.value,[f.layer,position(f.at),f.angle/1e6+"°",f.pads.length+" pads"].join(" · "),
      [f.id,...f.pads.map(p=>p.id)]);
    let count=0;
    for (const p of f.pads) {
      const drill=p.drill?"Drill "+position([p.drill.width,p.drill.height]):"No drill";
      add(p.id,label+" · Pad "+(p.number||"—")+" (#"+(++count)+")",
        [p.type,p.shape,position(p.at),p.angle/1e6+"°",drill,p.layers.join(", ")].join(" · "),[p.id],[f.id,p.net]);
    }
  }
  for (const part of board.parts) {
    const ref=refs.get(part.footprint)!;
    add(part.id,"Part "+ref,part.pins.length+" logical pins",objects.get(part.footprint)!.marks,[part.footprint]);
    for (const pin of part.pins) {
      for (const [i,id] of pin.occurrences.entries()) {
        const label=ref+" · Pin "+pin.number+(i?" (#"+(i+1)+")":"");
        add(id,label,pin.occurrences.length+" occurrences · "+pin.pads.length+" pads",pin.pads,
          i?[pin.id]:[part.id,pin.net,...pin.pads]);
      }
    }
  }
  for (const t of board.traces) add(t.id,(t.mid?"Arc ":"Trace ")+t.layer,
    position(t.start)+" → "+position(t.end)+" · "+t.width/1e6+" mm wide",[t.id],[t.net]);
  for (const v of board.vias) add(v.id,"Via "+v.type,[position(v.at),v.layers.join(", "),
    v.drill?"Drill "+position([v.drill.width,v.drill.height]):"Drill unknown"].join(" · "),[v.id],[v.net]);
  for (const z of board.zones) add(z.id,z.keepout?"Keepout":"Zone",z.layers.join(", ")+" · "+z.fills.length+
    " stored polygons · Freshness unknown",[z.id],[z.net]);
  for (const n of board.nets) {
    const entry=objects.get(n.id)!;
    entry.marks=Array.from(entry.links);
  }
  return objects;
}

const labels={pcb:"PCB",schematic:"Schematic","3d":"3D",checks:"Checks",copper:"Copper",parts:"Parts",guides:"Logical guides"};
const views=Object.keys(labels) as View[];
const supported:View[]=["pcb","3d","checks","copper","parts"];

export function inspection(host:HTMLElement,options:Options,data:InspectionView,reload:()=>void) {
  const flags=options.interaction;
  const selectable=flags?.select!==false;
  const allowed=supported.filter(v=>!options.allowedViews || options.allowedViews.includes(v));
  let view=options.view??allowed[0];
  const instances=data.assembly?.instances??[];
  const scopes=[
    ...instances.map(i=>({key:"instance:"+i.id,design:i.design,instance:i})),
    ...data.boards.map(b=>({key:"board:"+b.id,design:b.id,instance:null})),
  ];
  const matches=scopes.filter(s=>s.key===options.board || s.key.split(":")[1]===options.board);
  let scope=options.board?(matches.length===1?matches[0]:undefined):scopes.length===1?scopes[0]:undefined;
  let selected=selectable?options.selected??"":"";
  let board:InspectionBoard|undefined, objects=new Map<string,Entry>();
  const header=node("header"), nav=node("nav"), workspace=node("div"), footer=node("footer");
  const picker=node("select"), link=node("a","Full screen"), output=node("output"), retry=button("Reload",reload);
  const side=node("aside"), search=node("input"), list=node("div"), details=node("aside");
  const article=node("article"), tools=node("div"), stage=node("div");
  const full=options.fullscreen;
  if (full?.revision && sameRevision(data.revision,full.revision) && URL.canParse(full.href,document.baseURI)) {
    const url=new URL(full.href,document.baseURI);
    if (["https:","http:"].includes(url.protocol)) link.href=url.href;
  }
  picker.setAttribute("aria-label","Board");
  picker.append(new Option("Choose board",""));
  for (const s of scopes) picker.append(new Option(s.key+(s.instance && !s.instance.transform?" · Unplaced":""),s.key));
  picker.value=scope?.key??"";
  header.append(node("strong",data.revision.project),picker,link);
  nav.setAttribute("aria-label","Views");
  for (const v of allowed) {
    const tab=button(labels[v],()=>choose(v));
    tab.dataset.view=v;
    nav.append(tab);
  }
  details.setAttribute("aria-label","Inspector");
  details.className="zpg-inspection";
  search.type="search";
  search.placeholder="Find object   /";
  search.setAttribute("aria-label","Find object");
  list.className="zpg-list zpg-objects";
  side.append(node("h2","Objects"),search,list);
  stage.className="zpg-stage";
  stage.setAttribute("aria-label","Drawing");
  stage.tabIndex=0;
  tools.className="zpg-tools";
  article.append(tools,stage);
  workspace.className="zpg-workspace";
  workspace.append(side,article,details);
  footer.append(output,retry,node("small","Read only"));
  host.append(header,nav,workspace,footer);

  let stale="",note="";
  function status(message:string,canRetry=false) {
    stale=message;
    retry.hidden=!canRetry;
    link.hidden=!!stale || !link.hasAttribute("href");
    report();
  }
  function report() {
    output.textContent=stale || [note,board?.correspondence,"Snapshot "+data.revision.manifest.slice(0,10),
      "External tests not run"].filter(Boolean).join(" · ");
  }
  function target(entry:Entry) {
    const b=button(entry.label,()=>{
      const refocus=b.matches(":focus-visible");
      select(entry.id);
      if (refocus) (details.querySelector("button")??stage).focus({preventScroll:true});
    });
    b.title=b.dataset.object=entry.id;
    b.disabled=!selectable;
    b.setAttribute("aria-pressed",String(selected===entry.id));
    return b;
  }
  function paginate(container:HTMLElement,entries:Entry[]) {
    let cursor=0;
    const more=button("More",next);
    function next() {
      more.remove();
      const end=Math.min(cursor+64,entries.length);
      for (;cursor<end;cursor++) container.append(target(entries[cursor]!));
      if (cursor<entries.length) container.append(more);
    }
    next();
  }
  function results() {
    list.replaceChildren();
    const q=search.value.toLowerCase();
    const rows=Array.from(objects.values()).filter(e=>(e.label+" "+e.id).toLowerCase().includes(q));
    paginate(list,rows);
    if (!rows.length && board) list.append(node("small","No matches"));
  }
  search.oninput=results;
  search.onkeydown=e=>{
    if (e.key==="Enter") {
      e.preventDefault();
      e.stopPropagation();
      list.querySelector<HTMLButtonElement>("button[data-object]")?.click();
    }
  };
  function describe() {
    details.replaceChildren();
    details.scrollTop=details.scrollLeft=0;
    const entry=objects.get(selected);
    if (!board) return;
    details.append(node("h2","Inspector"));
    if (entry) {
      const identity=node("div");
      identity.append(node("strong",entry.label),node("small",entry.id));
      details.append(identity,button("Clear selection",()=>select("")),node("p",entry.description));
      paginate(details,Array.from(entry.links,id=>objects.get(id)!));
    } else {
      details.append(node("strong",scope!.key),node("p",board.parts.length+" linked parts · "+
        board.footprints.length+" footprints · "+board.nets.length+" nets"),
        node("p",board.correspondence==="board-only"?"No schematic proof":"Terminal match only"),
        node("p","Stored fills only · Freshness unknown · No path analysis"));
      if (scope?.instance && !scope.instance.transform) details.prepend(node("strong","Unplaced · Local coordinates"));
      if (board.warnings.length) {
        const warnings=node("p",board.warnings.join(" · "));
        warnings.className="zpg-warnings";
        details.append(warnings);
      }
    }
  }
  const cameras=new Map<string,{zoom:number;x:number;y:number;yaw:number;layer:string}>();
  function camera() {
    const key=(scope?.key??"")+" "+view;
    if (!cameras.has(key)) cameras.set(key,{zoom:1,x:0,y:0,yaw:.45,layer:""});
    return cameras.get(key)!;
  }
  let repaint=()=>{};
  function move(dx:number,dy:number,scale=1) {
    const c=camera();
    if (flags?.pan!==false) { c.x+=dx;c.y+=dy; }
    if (flags?.zoom!==false) c.zoom=Math.max(.25,Math.min(100,c.zoom*scale));
    repaint();
  }
  function fit() {
    Object.assign(camera(),{x:0,y:0,zoom:1});
    repaint();
  }
  function render() {
    note="";
    repaint=()=>{};
    host.dataset.view=view??"";
    host.dataset.scope=scope?.key??"";
    host.dataset.revision=data.revision.manifest;
    host.dataset.selected=objects.has(selected)?selected:"";
    Array.from(nav.children).forEach((b,i)=>b.setAttribute("aria-pressed",String(allowed[i]===view)));
    tools.replaceChildren();
    stage.replaceChildren();
    stage.classList.remove("zpg-scroll");
    describe();
    for (const b of list.querySelectorAll<HTMLElement>("button[data-object]"))
      b.setAttribute("aria-pressed",String(selected===b.dataset.object));
    if (!view || !allowed.includes(view)) stage.append(node("p","This view is unavailable for inspection data."));
    else if (view==="checks") {
      const section=node("section");
      section.append(node("h3","Inspection evidence"),node("p","Revision "+data.revision.manifest),
        node("p","View 3 · "+data.hash),node("p","Stored fills may be stale. No electrical, manufacturing or hardware tests."));
      for (const o of data.origins) section.append(node("p",o.source+" · "+o.format+" "+o.formatVersion+" · "+o.hash));
      for (const b of data.boards) section.append(node("p",[b.id,b.correspondence,...b.warnings].join(" · ")));
      for (const i of instances) section.append(node("p",i.id+" · "+i.design+(i.transform?" · Placed":" · Unplaced")));
      stage.classList.add("zpg-scroll");
      stage.append(section);
    } else if (view==="3d" && instances.length && !scope) draw();
    else if (!board) stage.append(node("p","Choose a board or occurrence."));
    else if (view==="parts") {
      const section=node("section");
      section.append(node("h3","Footprints"));
      paginate(section,board.footprints.map(f=>objects.get(f.id)!));
      stage.classList.add("zpg-scroll");
      stage.append(section);
    } else draw();
    if (selected && !objects.has(selected)) note="Selection unavailable · "+note;
    report();
  }
  function draw() {
    const c=camera(), model=view==="3d";
    const {image,fit:measure}=drawing(model?"3D wireframe":view==="pcb"?"PCB":"Copper");
    const entry=objects.get(selected);
    const marks=new Set(entry?.marks);
    if (model && entry) {
      for (const fp of board!.footprints) if (fp.pads.some(p=>marks.has(p.id))) marks.add(fp.id);
    }
    let omitted=0;
    if (model) {
      const overview=!scope || !!scope.instance?.transform;
      const placed=instances.filter(i=>i.transform);
      note="Wireframe · Anchor proxies only";
      if (overview && placed.length<instances.length) note+=" · "+(instances.length-placed.length)+" unplaced omitted";
      if (scope?.instance && !scope.instance.transform) note+=" · Unplaced, local only";
      const items=overview?placed.map(i=>({key:"instance:"+i.id,board:data.boards.find(b=>b.id===i.design)!,t:i.transform})):
        [{key:scope!.key,board:board!,t:null}];
      if (!items.length) {stage.append(node("p","No placed boards. Choose a local board."));return;}
      if (items.some(i=>i.board.thickness===null)) note+=" · Unknown thickness shown at datum";
      for (const i of items) {
        const frame=wireframe(i.board,i.t,c.yaw,i.key===scope?.key?marks:new Set());
        frame.body.dataset.scope=i.key;
        image.append(frame.body);
        omitted+=frame.omitted;
      }
      tools.append(button("Rotate",()=>{c.yaw+=Math.PI/6;render();stage.focus();}));
    } else {
      const layout=layoutBoard(board!,marks,c.layer,view==="pcb");
      image.append(layout.body);
      omitted=layout.omitted;
      const layer=node("select");
      layer.setAttribute("aria-label","Copper layer");
      layer.append(new Option("All layers",""));
      const names=new Set(["F.Cu","B.Cu",...board!.traces.map(t=>t.layer),
        ...board!.footprints.flatMap(f=>f.pads.flatMap(p=>p.layers)),...board!.zones.flatMap(z=>z.layers)]);
      for (const name of names) if (name.endsWith(".Cu") && name!=="*.Cu") layer.append(new Option(name,name));
      layer.value=c.layer;
      layer.onchange=()=>{c.layer=layer.value;render();stage.focus();};
      tools.append(layer);
      if (board!.zones.length) note="Stored fills · Freshness unknown";
    }
    if (omitted) note+=" · "+omitted+" unsupported shapes omitted";
    if (flags?.zoom!==false) tools.append(button("−",()=>move(0,0,.8)),button("+",()=>move(0,0,1.25)));
    if (flags?.pan!==false || flags?.zoom!==false) tools.append(button("Fit",fit));
    stage.append(image);
    const paint=measure();
    repaint=()=>paint(c.zoom,c.x,c.y);
    repaint();
    if (!image.querySelector("path,rect,polygon")) stage.replaceChildren(node("p","No visible geometry."));
  }
  function choose(next:View) {
    if (!allowed.includes(next)) return;
    view=next;
    render();
  }
  function select(id:string) {
    if (!selectable) return;
    selected=id;
    render();
  }
  function switchBoard(id:string) {
    scope=scopes.find(s=>s.key===picker.value);
    board=data.boards.find(b=>b.id===scope?.design);
    objects=board?index(board):new Map();
    selected=id;
    search.value="";
    results();
    render();
  }
  picker.onchange=()=>switchBoard("");
  let press:{x:number;y:number;pointer:number;item:SVGElement|null;drag:boolean}|undefined;
  stage.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0 || !(e.target instanceof SVGElement)) return;
    press={x:e.clientX,y:e.clientY,pointer:e.pointerId,item:e.target.closest<SVGElement>("[data-pick]"),drag:false};
    stage.setPointerCapture(e.pointerId);
    stage.focus({preventScroll:true});
  };
  stage.onpointermove=e=>{
    if (!press || press.pointer!==e.pointerId) return;
    const dx=e.clientX-press.x,dy=e.clientY-press.y;
    if (!press.drag && Math.hypot(dx,dy)<4) return;
    press.drag=true;
    move(dx,dy);
    press.x=e.clientX;press.y=e.clientY;
  };
  stage.onpointerup=e=>{
    if (!press || press.pointer!==e.pointerId) return;
    const {item,drag}=press;
    press=undefined;
    if (!item || drag || !selectable || !stage.contains(item)) return;
    const key=item.closest<SVGElement>("[data-scope]")?.dataset.scope;
    if (key && key!==picker.value) {picker.value=key;switchBoard(item.dataset.pick!);}
    else select(item.dataset.pick!);
  };
  stage.onlostpointercapture=()=>{press=undefined;};
  host.onkeydown=e=>{
    if (e.ctrlKey || e.altKey || e.metaKey || e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
    const next=views[Number(e.key)-1];
    if (next) choose(next);
    else if (e.key.toLowerCase()==="c") choose("copper");
    else if (e.key==="/") search.focus();
    else if (e.key==="0") fit();
    else if (e.key==="+" || e.key==="=") move(0,0,1.25);
    else if (e.key==="-") move(0,0,.8);
    else if (e.key==="Escape") select("");
    else if (e.key==="ArrowLeft") move(-24,0);
    else if (e.key==="ArrowRight") move(24,0);
    else if (e.key==="ArrowUp") move(0,-24);
    else if (e.key==="ArrowDown") move(0,24);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  status("");
  switchBoard(selected);
  return {status,dispose(){
    host.onkeydown=null;
    host.replaceChildren();
    for (const key of ["view","scope","revision","selected"]) delete host.dataset[key];
  }};
}
