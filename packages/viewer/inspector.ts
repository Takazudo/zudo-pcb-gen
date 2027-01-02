import { sameRevision } from "../contracts/index.ts";
import type { View as ProjectView } from "../project/view.ts";
import { home, observeSize, type Camera } from "../../apps/viewer/src/features/scene/render.ts";
import type { PageCursor } from "../../apps/viewer/src/features/schematic/index.ts";
import { connectors, partOrder, path, probe, sameAssignment, scopes, sheetFor, type Board, type Probe } from "./probe.ts";
import { assembly, drawAssembly } from "./assembly.ts";
import { guides, pcb, scene, schematic } from "./render.ts";
import type { Options } from "./mount.ts";

const titles={pcb:"PCB",schematic:"Schematic","3d":"3D",checks:"Checks",copper:"Copper",parts:"Parts",guides:"Logical guides"};
export type View=keyof typeof titles;
const views=Object.keys(titles) as View[];
const physical=(view:View)=>["pcb","copper","3d","guides"].includes(view);
type Location={scope:string;sheet:string;view:View;id:string;local?:boolean};
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text="") {
  const element=document.createElement(tag);
  element.textContent=text;
  return element;
}
function button(text:string, action:()=>void, pressed?:boolean) {
  const b=node("button",text);
  b.type="button";
  b.title=text;
  b.onclick=action;
  if (pressed!==undefined) b.setAttribute("aria-pressed",String(pressed));
  return b;
}
function picker(label:string) {
  const select=node("select");
  select.setAttribute("aria-label",label);
  return select;
}

export function inspector(host:HTMLElement, options:Options, reload:()=>void) {
  const flags=options.interaction;
  const selectable=flags?.select!==false;
  const allowed=views.filter(v=>!options.allowedViews || options.allowedViews.includes(v));
  const header=node("header"), nav=node("nav"), workspace=node("div"), footer=node("footer");
  const menu=node("div"), details=node("aside"), networks=node("aside"), tools=node("div");
  const article=node("article"), stage=node("div"), list=node("div"), search=node("input");
  const project=node("strong"), boardPicker=picker("Board"), sheetPicker=picker("Sheet");
  const back=button("Back",goBack), trigger=button("☰",()=>menu.hidden ? openMenu(trigger) : dismiss());
  const statusLine=node("output"), retry=button("Reload",reload), fullscreen=node("a","Full screen");
  trigger.setAttribute("aria-label","Application menu");
  trigger.setAttribute("aria-haspopup","menu");
  trigger.setAttribute("aria-expanded","false");
  menu.id=host.id+"-menu";
  trigger.setAttribute("aria-controls",menu.id);
  menu.setAttribute("role","menu");
  menu.hidden=retry.hidden=fullscreen.hidden=true;
  stage.tabIndex=0;
  stage.setAttribute("aria-label","Drawing");
  search.type="search";
  search.placeholder="Find net or pin   /";
  search.setAttribute("aria-label","Find net or pin");
  nav.setAttribute("aria-label","Views");
  details.setAttribute("aria-label","Inspector");
  workspace.className="zpg-workspace";
  stage.className="zpg-stage";
  tools.className="zpg-tools";
  menu.className="zpg-menu";
  list.className="zpg-list";
  networks.append(node("h2","Networks"),search,list);
  article.append(tools,stage);
  workspace.append(networks,article,details);
  header.append(trigger,project,back,boardPicker,sheetPicker,fullscreen);
  footer.append(statusLine,retry,node("small","Read only"));
  host.append(header,nav,workspace,footer,menu);

  let data:ProjectView, location:Location, board:Board|undefined, selected:Probe;
  let history:Location[]=[];
  let cursor:PageCursor={}, start="", notice="", stale="";
  let camera=home(), repaint=()=>{};
  let stack:ReturnType<typeof assembly>|undefined, stackCamera=home(), isolated=false;
  let hit:ReturnType<typeof drawAssembly>;
  const concealed=new Set<string>();
  function product() {
    return location.view==="3d" && !!stack && !location.local && (!location.scope ||
      stack.placed.some(o=>o.scope===location.scope));
  }
  function overview() {
    isolated=false;
    const copies=stack!.placed.filter(o=>o.local.board===board);
    const scope=copies.find(o=>o.scope===location.scope)?.scope ??
      (location.scope.startsWith("board:") && copies.length===1 ? copies[0]!.scope : "");
    if (scope) concealed.delete(scope);
    navigate({scope,id:scope ? location.id : "",local:false});
  }
  function stackDetails() {
    const {placed,notes}=stack!;
    const label=selected.part?.ref ?? selected.net?.name;
    details.append(node("strong",location.scope ? [location.scope.slice(9),label].filter(Boolean).join(" · ") : "Product overview"));
    for (const {id,scope} of placed) {
      const shown=!concealed.has(scope);
      const b=button((shown?"Hide ":"Show ")+id,()=>{
        isolated=false;
        if (shown) concealed.add(scope); else concealed.delete(scope);
        if (shown && location.scope===scope) {
          location={...location,id:"",scope:""};
          start=search.value="";
        }
        render();
      },shown);
      b.dataset.occurrence=scope;
      // Tab can leave a partly visible label clipped. Scroll only this
      // Inspector and leave pointer targets in place during activation.
      b.onfocus=()=>{
        if (!b.matches(":focus-visible")) return;
        const box=b.getBoundingClientRect(), frame=details.getBoundingClientRect();
        if (box.left<frame.left || box.right>frame.right)
          details.scrollLeft+=box.left-frame.left+(box.width-frame.width)/2;
      };
      details.append(b);
    }
    details.append(node("p",[...notes,"Rectangles only · Nominal thickness required · Illustrative"].join(" · ")));
  }
  let opener:HTMLElement|SVGElement=trigger;
  const preferences=new Map<string,{cameras:Map<string,Camera>; hidden:Set<string>; refs:boolean}>();
  // A queued first observation or a resize must not dismiss a newly
  // opened menu. Keep its position and focus anchored to this mount.
  const resize=observeSize(()=>{if (!menu.hidden) placeMenu();repaint();});
  resize.observe(host);
  resize.observe(stage);
  function status(message:string,canRetry=false) {
    stale=message;
    retry.hidden=!canRetry;
    fullscreen.hidden=!!stale || !fullscreen.hasAttribute("href");
    report();
  }
  function report() {
    statusLine.title=statusLine.textContent=stale || notice ||
      "Snapshot "+data.revision.manifest.slice(0,10)+" · Partial checks · External tests not run";
  }
  function dismiss(restore=true) {
    if (menu.hidden) return;
    menu.hidden=true;
    menu.replaceChildren();
    trigger.setAttribute("aria-expanded","false");
    if (restore) {
      const owner=opener.closest<HTMLElement|SVGElement>("button:enabled,[tabindex]");
      (owner && host.contains(owner) ? owner : stage).focus({preventScroll:true});
    }
  }
  function openMenu(anchor:HTMLElement|SVGElement, id?:string) {
    opener=anchor;
    const entries=allowed.map(v=>button((id?"Show in ":"")+titles[v],()=>{
      dismiss();
      if (id) pick(id,v); else navigate({view:v});
    }));
    entries.push(button("Fit drawing",()=>{dismiss();fit();}));
    for (const b of entries) b.setAttribute("role","menuitem");
    menu.replaceChildren(...entries);
    menu.hidden=false;
    trigger.setAttribute("aria-expanded","true");
    placeMenu();
    entries[0]!.focus();
  }
  function placeMenu() {
    const box=host.getBoundingClientRect(), a=opener.getBoundingClientRect();
    menu.style.left=Math.max(4,Math.min(a.left-box.left,box.width-menu.offsetWidth-4))+"px";
    menu.style.top=Math.max(4,Math.min(a.bottom-box.top,box.height-menu.offsetHeight-4))+"px";
  }
  const onBlur=(e:FocusEvent)=>{if (!host.contains(e.relatedTarget as Node|null)) dismiss(false);};
  host.addEventListener("focusout",onBlur);
  host.onpointerdown=e=>{
    const target=e.target as Element;
    if (!menu.contains(target) && target!==trigger) dismiss(false);
    // WebKit does not reliably focus buttons on pointer activation.
    const owner=target.closest<HTMLElement>("button,[tabindex]");
    if (owner && host.contains(owner) && !target.closest("select,input")) owner.focus({preventScroll:true});
  };

  function design(scope:string) { return scopes(data).find(s=>s.key===scope)?.design; }
  function navigate(next:Partial<Location>) {
    if (next.view && !allowed.includes(next.view)) return;
    history.push(location);
    if (history.length>64) history.shift();
    if (next.scope!==undefined && next.scope!==location.scope) {
      concealed.delete(next.scope);
      isolated=false;
      if (next.scope.startsWith("instance:")) next.local=false;
    }
    const changed=next.scope!==undefined && next.scope!==location.scope;
    if (changed) {start="";search.value="";}
    // An instance and its design are the same board. Keep the chosen sheet.
    if (changed && next.sheet===undefined && design(next.scope!)!==design(location.scope))
      next={...next,sheet:sheetFor(data,design(next.scope!),location.sheet)};
    if (changed || next.sheet || next.id) cursor={};
    location={...location,...(changed && {id:""}),...next};
    notice="";
    render();
  }
  function goBack() {
    const previous=history.pop();
    if (!previous) return;
    location=previous;
    isolated=false;
    concealed.delete(location.scope);
    notice=start=search.value="";
    cursor={};
    render();
  }
  function pick(id:string,view=location.view,scope=location.scope) {
    if (!selectable) return;
    const target=probe(data,id);
    if (!target.valid) return;
    if (target.design!== (design(scope) ?? null)) {
      if (product() && view==="3d" && target.design) {
        const copies=stack!.placed.filter(o=>o.local.board.id===target.design && !concealed.has(o.scope));
        if (copies.length!==1) {notice="Choose a visible instance for this selection";report();return;}
        scope=copies[0]!.scope;
      } else scope=target.design ? "board:"+target.design : "";
    }
    const sheet=target.sheets.includes(location.sheet) ? location.sheet : target.sheets[0] ?? location.sheet;
    navigate({id,scope,sheet,view});
  }
  function choice(id:string,label:string,view=location.view) {
    const b=button(label,()=>pick(id,view),location.id===id);
    b.dataset.object=id;
    b.disabled=!selectable;
    return b;
  }
  function showNets() {
    const query=search.value.trim().toLowerCase();
    const entries=[];
    for (const net of data.nets) {
      if (board && net.board!==board.id) continue;
      const pins=data.parts.flatMap(p=>p.pins.filter(t=>t.net===net.id).map(t=>({id:t.id,label:p.ref+"."+t.number})));
      const matches=pins.filter(p=>p.label.toLowerCase().includes(query));
      const duplicate=data.nets.some(other=>other!==net && other.board===net.board && other.name===net.name);
      const label=(net.board && !board ? net.board+" · " : "")+net.name+
        (duplicate ? " · "+net.sources.join(", ") : "")+(net.status ? " · Unresolved" : "");
      if (query && matches.length) for (const p of matches) entries.push(choice(p.id,p.label+" · "+label));
      if (label.toLowerCase().includes(query) || net.id.includes(query)) {
        const b=choice(net.id,label);
        b.setAttribute("aria-pressed",String(selected.net===net));
        b.title=net.id;
        entries.push(b);
      }
    }
    list.replaceChildren(...entries.length ? entries : [node("p","No matches")]);
  }
  search.oninput=showNets;
  boardPicker.onchange=()=>navigate({scope:boardPicker.value});
  sheetPicker.onchange=()=>navigate({sheet:sheetPicker.value});

  function inspect() {
    const {net,pin,part}=selected;
    const item=selected.item ?? (pin && selected.pads.length===1
      ? board?.copper.find(c=>c.id===selected.pads[0]) : undefined);
    details.replaceChildren(node("h2","Inspector"));
    if (product()) stackDetails();
    if (part) {
      details.append(node("h3",part.ref+" · "+part.value),node("small",part.id));
      const model=board?.models.find(m=>m.part===part.id);
      if (model) details.append(node("p",model.at.map(n=>n/1e6).join(", ")+" mm · "+model.state+" model · proxy"));
      for (const terminal of part.pins) {
        const signal=data.nets.find(n=>n.id===terminal.net)!;
        details.append(choice(terminal.id,part.ref+"."+terminal.number+" · "+signal.name));
      }
    }
    if (net) {
      details.append(node("h3",net.name),node("small",net.id));
      if (net.status) details.append(node("p","Unresolved · One known pin · No PCB target"));
      if (item) details.append(node("p",item.kind+" · "+item.id));
      for (const p of data.parts) for (const t of p.pins)
        if (t.net===net.id && p!==part) details.append(choice(t.id,p.ref+"."+t.number));
      for (const {link,target,scope} of connectors(data,location.scope,net.id)) {
        const b=button("Go to "+target.id+" · "+link.state,()=>pick(target.pin,location.view,scope));
        b.disabled=!selectable;
        details.append(b);
      }
    }
    if (!part && !net) details.append(node("p",selectable?"Select a net, part or terminal.":"Selection disabled"));
    const route=board && start && item ? path(board,start,item.id) : [];
    if (board && location.view==="copper") {
      const groups=board.nets.find(n=>n.id===net?.id)?.groups;
      if (groups) {
        details.append(node("p",(groups.length===1?"Connected":"Disconnected")+" · "+groups.length+(groups.length===1?" pad group":" pad groups")));
        groups.forEach((g,i)=>{
          details.append(node("h2","Group "+(i+1)));
          for (const id of g) details.append(choice(id,id));
        });
      }
      if (item) {
        const neighbors=board.graph.find(g=>g.id===item.id)!.neighbors;
        details.append(node("h2","Contacts · "+neighbors.length));
        for (const id of neighbors) details.append(choice(id,id));
        if (selectable && flags?.path!==false) {
          details.append(button(start?"Clear path":"Start path",()=>{start=start?"":item.id;render();}));
          if (start) details.append(node("p",route.length?"Path · "+route.join(" → "):"No copper path from "+start));
        }
      }
    }
    if (board && ["pcb","copper"].includes(location.view))
      details.append(node("p","Same-net geometry only · Stored fills unavailable · Freshness unknown"));
    if (board && location.view==="3d") {
      const instance=data.assembly?.instances.find(i=>"instance:"+i.id===location.scope);
      if (instance && !instance.transform) details.append(node("p","Unplaced instance · Local coordinates only"));
      details.append(node("p","Illustrative proxies · Models "+board.modelStatus));
      for (const p of data.parts.filter(p=>p.board===board!.id)) details.append(choice(p.id,p.ref+" · "+p.value));
    }
    if (!cursor.anchor && part) cursor.anchor=pin?.id ?? part.pins[0]!.id;
    return route;
  }
  function reportView(view:View) {
    const panel=node("section");
    panel.tabIndex=0;
    panel.append(node("h2",titles[view]));
    if (view==="parts") {
      for (const p of partOrder(data,board?.id)) {
        const b=choice(p.id,[p.board ?? "Unassigned",p.ref,p.value,p.id].join(" · "),
          allowed.includes("schematic") ? "schematic" : location.view);
        panel.append(b);
      }
    } else {
      panel.append(node("p","Partial checks · File snapshot only · External tests not run"));
      for (const d of data.diagnostics) {
        const label=[d.category,d.code.split(".").at(-1),d.object,...(d.peer ? [d.peer] : [])].join(" · ");
        const target=probe(data,d.object);
        if (target.valid) {
          const view=target.net && !target.net.status?"copper":"schematic";
          panel.append(choice(d.object,label,allowed.includes(view)?view:location.view));
        } else if (design(d.object)) {
          const view=d.category==="models"?"3d":"pcb";
          panel.append(button(label,()=>navigate({scope:d.object,id:"",view:allowed.includes(view)?view:location.view})));
        } else {
          const link=data.links.find(l=>"link:"+l.id===d.object);
          const port=data.ports.find(p=>p.id===link?.from);
          panel.append(port ? choice(port.pin,label,allowed.includes("schematic")?"schematic":location.view) : node("p",label));
        }
      }
    }
    stage.append(panel);
  }
  function clearStage() {
    repaint=()=>{};
    hit=undefined;
    const canvas=stage.querySelector("canvas");
    if (canvas) canvas.width=canvas.height=0;
    stage.replaceChildren();
  }
  function render() {
    const active=document.activeElement;
    const focus=host.contains(active) && active instanceof Element ? active : null;
    const occurrence=focus?.getAttribute("data-occurrence");
    const anchor=occurrence && focus?.getBoundingClientRect();
    const key=focus?.getAttribute("data-object") ?? focus?.getAttribute("data-pick");
    const label=focus?.getAttribute("aria-label") ?? focus?.getAttribute("title");
    dismiss(false);
    const {view,scope,sheet,id}=location;
    if (view==="3d" && data.assembly && allowed.includes(view)) stack ??= assembly(data);
    const overviewMode=product();
    const choices=scopes(data);
    const page=data.sheets.find(s=>s.id===sheet);
    board=data.boards.find(b=>b.id===design(scope));
    selected=probe(data,id);
    host.dataset.view=view;
    host.toggleAttribute("data-assembly",overviewMode);
    host.dataset.scope=scope;
    host.dataset.selected=id;
    host.dataset.revision=data.revision.manifest;
    project.title=project.textContent="Zudo PCB · "+data.revision.project;
    back.disabled=!history.length;
    boardPicker.replaceChildren(new Option(data.boards.length?"Choose board":"No board",""),
      ...choices.map(s=>new Option(s.label,s.key)));
    boardPicker.value=scope;
    boardPicker.disabled=!choices.length;
    sheetPicker.replaceChildren(new Option("Choose sheet",""),...data.sheets.map(s=>new Option(s.title || s.id,s.id)));
    sheetPicker.value=page?.id ?? "";
    sheetPicker.hidden=view!=="schematic";
    sheetPicker.title=page?.title ?? "Choose sheet";
    boardPicker.title=boardPicker.selectedOptions[0]!.text;
    nav.replaceChildren(...allowed.map(v=>{
      const b=button(titles[v],()=>navigate({view:v}),view===v);
      b.dataset.view=v;
      b.disabled=physical(v) && !data.boards.length;
      if (b.disabled) b.title="Unavailable · Circuit only";
      return b;
    }));
    showNets();
    clearStage();
    const route=inspect();
    const prefs=preferences.get(scope) ?? {cameras:new Map<string,Camera>(),hidden:new Set<string>(),refs:true};
    preferences.set(scope,prefs);
    const {cameras,hidden}=prefs;
    const cameraKey=view==="schematic"?view+"/"+sheet:view;
    camera=overviewMode ? stackCamera : cameras.get(cameraKey) ?? home();
    if (!overviewMode) cameras.set(cameraKey,camera);
    tools.replaceChildren();
    tools.hidden=view==="parts" || view==="checks";
    stage.classList.toggle("zpg-scroll",tools.hidden);
    if (view==="pcb" || view==="copper") for (const layer of ["F.Cu","B.Cu"]) {
      const b=button(layer,()=>{hidden.has(layer)?hidden.delete(layer):hidden.add(layer);render();},!hidden.has(layer));
      b.dataset.layer=layer;
      tools.append(b);
    }
    if (flags?.zoom!==false) {
      const minus=button("−",()=>zoom(.8)), plus=button("+",()=>zoom(1.25));
      minus.title="Zoom out";plus.title="Zoom in";
      tools.append(minus,button("Fit",fit),plus);
    }
    if (view==="3d" && flags?.pan!==false)
      tools.append(button("Turn",()=>{camera.yaw+=30;transform();}));
    if (view==="3d" && stack && allowed.includes(view)) {
      if (!overviewMode) tools.append(button("Assembly",overview));
      else {
        if (flags?.pan!==false) {
          const turn=(tilt:number)=>{Object.assign(camera,{yaw:0,tilt});transform();};
          tools.append(button("Front",()=>turn(0)),button("Rear",()=>turn(180)));
        }
        const isolate=button("Isolate",()=>{isolated=!isolated;render();},isolated && !!scope);
        isolate.disabled=!scope;
        const local=button("Local",()=>navigate({local:true}));
        local.disabled=!scope;
        tools.append(isolate,local,button("Reset",()=>{
          isolated=false;
          concealed.clear();
          stackCamera=home();
          render();
        }));
      }
    }
    if (!allowed.includes(view)) stage.append(node("p","Unsupported or restricted view · Choose an available tab"));
    else if (physical(view) && !board && !overviewMode)
      stage.append(node("p",data.boards.length?"Choose an available board instance or design.":"Circuit only · No PCB available"));
    else if (view==="schematic")
      stage.append(page ? schematic(data,page,selected,cursor) : node("p","Unknown sheet · Choose a sheet"));
    else if (view==="parts" || view==="checks") reportView(view);
    else if (view==="guides") guides(stage,data,board!,selected);
    else if (view==="3d") {
      const canvas=node("canvas"), ctx=canvas.getContext("2d",overviewMode ? {willReadFrequently:true} : undefined);
      if (!ctx) stage.append(node("p","3D unavailable · Canvas 2D unsupported"));
      else if (overviewMode) {
        const visible=stack!.placed.filter(o=>!concealed.has(o.scope) && (!isolated || o.scope===scope));
        if (!visible.length) stage.append(node("p",stack!.placed.length ? "All boards hidden · Show a board or reset" : "No located boards · Choose a local board"));
        else {
          canvas.setAttribute("aria-label","Assembly · "+visible.map(o=>o.id).join(", "));
          stage.append(canvas);
          repaint=()=>{
            try {hit=drawAssembly(ctx,visible,camera,scope,selected);}
            catch {
              hit=undefined;
              repaint=()=>{};
              stage.replaceChildren(node("p","Assembly preview unavailable · Choose a local board"));
            }
          };
        }
      } else {
        canvas.setAttribute("aria-label","Illustrative board · "+board!.id);
        stage.append(canvas);
        repaint=()=>scene(data,board!,selected,ctx,camera);
      }
    } else {
      const panel=pcb(data,board!,selected,hidden,view==="copper"?route:[]);
      stage.append(panel.drawing);
      if (view==="pcb" && panel.total) {
        const toggle=button("Refs",()=>{
          prefs.refs=!prefs.refs;
          render();
        },prefs.refs);
        tools.insertBefore(toggle,tools.children[2] ?? null);
        // Crowded labels stay out. Say so on the drawing, where a changing
        // count cannot wrap the toolbar and resize the stage again.
        const missing=node("small");
        stage.append(missing);
        if (prefs.refs) repaint=()=>{
          panel.repaint();
          const rest=panel.hiddenRefs();
          missing.textContent=`${rest} of ${panel.total} refs hidden · Too little room`;
          missing.hidden=!rest;
        };
        else {
          panel.refs.remove();
          missing.remove();
        }
      } else panel.refs.remove();
    }
    transform();
    report();
    if (focus && !focus.isConnected) {
      const targets=host.querySelectorAll<HTMLElement|SVGElement>("button,[data-pick],select");
      const next=[...targets].find(t=>occurrence ? t.dataset.occurrence===occurrence : key ? (t.dataset.object ?? t.dataset.pick)===key :
        label && (t.getAttribute("aria-label") ?? t.getAttribute("title"))===label);
      (next ?? stage).focus({preventScroll:true});
      // WebKit can reset the Inspector scroll when its children are replaced.
      // Anchor Hide/Show inside this mount, allowing for a wider replacement.
      if (anchor && next) {
        const box=next.getBoundingClientRect(), frame=details.getBoundingClientRect();
        details.scrollLeft+=box.left-Math.max(frame.left,Math.min(anchor.left,frame.right-box.width));
        details.scrollTop+=box.top-Math.max(frame.top,Math.min(anchor.top,frame.bottom-box.height));
      }
    }
  }
  function transform() {
    const svg=stage.querySelector("svg");
    if (svg) svg.style.transform="translate("+camera.x+"px,"+camera.y+"px) scale("+camera.zoom+")";
    repaint();
  }
  function fit() {
    if (flags?.pan!==false) Object.assign(camera,product()?{x:0,y:0}:{x:0,y:0,yaw:home().yaw,tilt:home().tilt});
    if (flags?.zoom!==false) camera.zoom=1;
    transform();
  }
  function zoom(factor:number) {
    if (flags?.zoom===false || tools.hidden) return;
    camera.zoom=Math.min(32,Math.max(.25,camera.zoom*factor));
    transform();
  }
  stage.onwheel=e=>{
    if (flags?.zoom===false || tools.hidden) return;
    e.preventDefault();
    zoom(e.deltaY<0?1.25:.8);
  };
  let moved=false;
  stage.onpointerdown=e=>{
    moved=false;
    if (e.button || tools.hidden || flags?.pan===false) return;
    const before={...camera};
    stage.onpointermove=move=>{
      if (move.pointerId!==e.pointerId || !(move.buttons&1)) return;
      const dx=move.clientX-e.clientX, dy=move.clientY-e.clientY;
      if (!moved && Math.hypot(dx,dy)<4) return;
      moved=true;
      stage.setPointerCapture(e.pointerId);
      if (location.view==="3d" && !e.shiftKey) {
        camera.yaw=before.yaw+dx*.5;
        camera.tilt=before.tilt+dy*.5;
      } else { camera.x=before.x+dx; camera.y=before.y+dy; }
      transform();
    };
  };
  stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=()=>{stage.onpointermove=null;};
  function target(e:Event) {
    if (!selectable) return;
    const node=(e.target as Element).closest<SVGElement|HTMLElement>("[data-pick],[data-contact],[data-symbol],[data-net],[data-object]");
    if (!node || !host.contains(node)) return;
    const d=node.dataset;
    let id=d.pick ?? d.contact ?? d.symbol ?? d.object;
    if (d.net) {
      const nets=data.signals.find(n=>n.id===d.net)?.nets ?? [];
      const candidates=data.nets.filter(n=>nets.includes(n.id) && (!board || n.board===board.id));
      if (candidates.length!==1) {notice="Select a specific terminal or board";report();return;}
      id=candidates[0]!.id;
    }
    if (id) return {node,id};
  }
  stage.onclick=e=>{
    if (moved || (e.target as Element).closest("button,select")) return;
    if (hit && selectable) {
      const point=hit(e.clientX,e.clientY);
      if (point?.id) pick(point.id,"3d",point.scope);
      else if (point) navigate(point);
      return;
    }
    const t=target(e);
    if (t) pick(t.id);
  };
  host.oncontextmenu=e=>{
    const t=target(e);
    if (t) {e.preventDefault();openMenu(t.node,t.id);}
  };
  host.onkeydown=e=>{
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const key=e.key;
    if (!menu.hidden) {
      if (key==="Escape" || key==="Tab") {dismiss();if (key==="Escape") e.preventDefault();}
      if (["ArrowDown","ArrowUp","Home","End"].includes(key)) {
        e.preventDefault();
        const items=[...menu.querySelectorAll("button")];
        const index=items.findIndex(b=>b===document.activeElement);
        const next=key==="Home"?0:key==="End"?-1:index+(key==="ArrowDown"?1:-1);
        items[(next+items.length)%items.length]!.focus();
      }
      return;
    }
    if (e.target===search) {
      if (key==="Escape") {search.value="";showNets();stage.focus();}
      if (key==="Enter") {
        e.preventDefault();
        const buttons=list.querySelectorAll("button");
        if (buttons.length===1) buttons[0]!.click();
        else if (buttons.length>1) {notice="Choose a specific match";report();buttons[0]!.focus();}
      }
      return;
    }
    if (e.target instanceof HTMLSelectElement) return;
    if (key==="ContextMenu" || key==="F10" && e.shiftKey) {
      const t=target(e);
      if (t) {e.preventDefault();openMenu(t.node,t.id);}
      return;
    }
    if (e.target instanceof SVGElement && ["Enter"," "].includes(key)) {
      const t=target(e);
      if (t) {e.preventDefault();pick(t.id);}
      return;
    }
    const view=key.toLowerCase()==="c" ? "copper" : views[Number(key)-1];
    if (view && allowed.includes(view) && (!physical(view) || data.boards.length)) navigate({view});
    else if (key==="/") search.focus();
    else if (key==="Escape") navigate({id:""});
    else if (key==="0") fit();
    else if (["=","+","-"].includes(key)) zoom(key==="-"?.8:1.25);
    else if (key.startsWith("Arrow") && stage.contains(e.target as Node) && !tools.hidden && flags?.pan!==false) {
      const x=key==="ArrowLeft"?-1:key==="ArrowRight"?1:0;
      const y=key==="ArrowUp"?-1:key==="ArrowDown"?1:0;
      if (product() && !e.shiftKey) {camera.yaw+=x*10;camera.tilt+=y*10;}
      else {camera.x+=x*24;camera.y+=y*24;}
      transform();
    } else return;
    e.preventDefault();
  };

  function update(next:ProjectView) {
    const first=!data, comparable=!first && data.revision.project===next.revision.project;
    const previous=data;
    const priorScopes=comparable ? scopes(data) : [];
    data=next;
    stack=undefined;
    if (!comparable) {stackCamera=home();concealed.clear();isolated=false;}
    const choices=scopes(data);
    notice="";
    if (!comparable) {
      preferences.clear();history=[];cursor={};search.value=start="";
      const requested=options.board;
      const matches=choices.filter(c=>c.key===requested || c.key.split(":")[1]===requested);
      const scope=requested!==undefined ? matches.length===1 ? matches[0]!.key : "" :
        choices.length===1 ? choices[0]!.key : "";
      const view=options.view ?? allowed.find(v=>data.boards.length || !physical(v)) ?? allowed[0] ?? "schematic";
      location={scope,sheet:options.sheet ?? data.sheets[0]!.id,view,id:first && selectable ? options.selected ?? "" : ""};
      if (requested && !scope) notice="Unknown or ambiguous board";
      const init=probe(data,location.id);
      if (!requested && init.design && !scope) location.scope="board:"+init.design;
      // A selection outside the chosen board is refused below, so it has no say.
      const own=!location.scope || init.design===design(location.scope);
      if (!options.sheet) location.sheet=(own && init.sheets[0]) || sheetFor(data,design(location.scope),location.sheet);
    } else {
      const retained=(scope:string)=>!scope || !!design(scope) &&
        design(scope)===priorScopes.find(c=>c.key===scope)?.design;
      for (const scope of concealed) if (!retained(scope)) concealed.delete(scope);
      if (!retained(location.scope)) isolated=false;
      for (const scope of preferences.keys()) if (!retained(scope)) preferences.delete(scope);
      if (!retained(location.scope)) {
        location={...location,scope:"",id:""};
        notice="Board removed or reassigned";
        cursor={};start=search.value="";
      }
      if (location.id && !sameAssignment(previous,data,location.id)) {
        location={...location,id:""};
        notice="Selected object removed or reassigned";
        cursor={};start="";
      }
      if (start && !sameAssignment(previous,data,start)) {
        start="";
        notice="Path start removed or reassigned";
      }
      history=history.filter(h=>retained(h.scope) && (!h.id || sameAssignment(previous,data,h.id))
        && data.sheets.some(s=>s.id===h.sheet));
      if (!data.sheets.some(s=>s.id===location.sheet)) notice="Sheet removed · Choose a sheet";
    }
    const check=probe(data,location.id);
    if (location.id && (!check.valid || check.design!== (design(location.scope) ?? null))) {
      location={...location,id:""};
      notice="Selected object removed or unavailable on this board";
      cursor={};
    }
    fullscreen.removeAttribute("href");
    const link=options.fullscreen;
    if (link?.revision && sameRevision(data.revision,link.revision) && URL.canParse(link.href,document.baseURI)) {
      const url=new URL(link.href,document.baseURI);
      if (["https:","http:"].includes(url.protocol)) fullscreen.href=url.href;
    }
    status("");
    render();
  }
  return {update,status,dispose(){
    resize.disconnect();
    dismiss(false);
    clearStage();
    host.removeEventListener("focusout",onBlur);
    host.onkeydown=host.onpointerdown=host.oncontextmenu=null;
    host.replaceChildren();
  }};
}
