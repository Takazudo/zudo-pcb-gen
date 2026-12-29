import { readScene, type Manifest, type Scene } from "../../../../../packages/scene/index.ts";
import { home, observeSize, paint, type Marker } from "./render.ts";

type ProjectScene = {
  pcb:Blob; filename:string;
  selection:()=>{net:string|undefined; markers:readonly Marker[]; description:string};
  select:(net:string)=>void;
  mode:(linked:boolean)=>void;
};

export function sceneView(manifest?:Manifest) {
  let scene:Scene|undefined, revision=0, camera=home(), parts=true, mask=true;
  let project:ProjectScene|undefined, linked=false, loading=false, manual=false;
  let selected:string|undefined, source="";
  const panel=document.createElement("div");
  panel.style.cssText="display:grid;width:100%;height:100%;min-width:0;min-height:0;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(8rem,1fr) auto;overflow:auto";
  const controls=document.createElement("div");
  controls.style.cssText="display:flex;gap:var(--gap);flex-wrap:wrap;padding:var(--gap);justify-content:center";
  const status=document.createElement("div");
  status.setAttribute("role","status");
  status.style.cssText="padding:var(--gap) var(--inset);overflow-wrap:anywhere;color:var(--muted);font-size:.8rem;background:var(--panel)";
  const canvas=document.createElement("canvas");
  canvas.tabIndex=0;
  canvas.style.cssText="width:100%;height:100%;min-height:0;min-width:0;touch-action:none;cursor:grab";
  canvas.setAttribute("aria-label","3D board · Drag or arrows to orbit, Shift to pan, + and − to zoom, 0 to fit");
  const context=canvas.getContext("2d");
  const file=document.createElement("input");
  file.type="file";
  file.accept=".kicad_pcb";
  file.hidden=true;
  const summary=document.createElement("div");
  const highlight=document.createElement("select");
  highlight.setAttribute("aria-label","Highlight PCB net");
  highlight.style.cssText="min-width:0;max-width:10rem;background:var(--panel);color:inherit;border:1px solid var(--line);border-radius:5px;font:inherit";
  highlight.hidden=true;
  function select(name:string) {
    if (!scene) return;
    selected=name||undefined;
    if (linked) project?.select(name);
    redraw();
  }
  highlight.onchange=()=>select(highlight.value);
  controls.append(highlight);
  panel.append(controls,canvas,status);
  const probe=document.createElement("div");
  const redraw=()=>{
    const selection=linked && scene ? project?.selection() : undefined;
    const sameNet=selection?.net===selected;
    probe.textContent=selection?.net && !sameNet ? "" : selection?.description??"";
    if (scene && context) paint(context,scene,camera,parts,mask,selected,sameNet ? selection?.markers : []);
  };
  const observer=observeSize(redraw);
  function button(label:string,action:()=>void) {
    const element=document.createElement("button");
    element.textContent=label;
    element.onclick=()=>{action();redraw();};
    controls.append(element);
    return element;
  }
  const open=button("Open PCB",()=>file.click());
  const back=button("Project PCB",()=>{canvas.focus(); showProject();});
  back.hidden=true;
  controls.append(file);
  const zoom=(factor:number)=>{camera.zoom=Math.max(.25,Math.min(10,camera.zoom*factor));};
  const fit=()=>{camera=home();};
  button("Front",()=>{camera.tilt=0;camera.yaw=0;});
  button("Rear",()=>{camera.tilt=180;camera.yaw=0;});
  button("−",()=>zoom(.8)).setAttribute("aria-label","Zoom out 3D");
  button("+",()=>zoom(1.25)).setAttribute("aria-label","Zoom in 3D");
  button("Fit",fit);
  const bodies=button("Parts",()=>{parts=!parts;states();});
  const coating=button("Mask",()=>{mask=!mask;states();});
  const toggles=document.createElement("div");
  toggles.style.cssText="display:flex;gap:var(--gap)";
  toggles.append(bodies,coating);
  controls.append(toggles);
  function states() {
    bodies.setAttribute("aria-pressed",String(parts));
    coating.setAttribute("aria-pressed",String(mask));
    for (const item of controls.querySelectorAll("button")) item.disabled=item!==open && item!==back && !scene;
    open.disabled=!context;
  }
  states();
  const message=document.createElement("div");
  message.style.cssText="overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  const dimensionsLabel=document.createElement("div");
  message.textContent="3D unavailable";

  status.append(message,probe,dimensionsLabel,summary);
  function reset() {
    revision++;
    scene=selected=undefined;
    loading=linked=manual=false;
    parts=mask=true;
    canvas.onpointermove=null;
    canvas.width=0; // Discard pixels and the previous camera transform.
    highlight.hidden=back.hidden=true;
    highlight.replaceChildren();
    message.title=message.textContent="3D unavailable";
    dimensionsLabel.textContent=probe.textContent="";
    summary.textContent=context?"No project board · Open PCB to inspect a separate board.":"Canvas rendering is disabled.";
    states();
  }
  reset();
  function showProject() {
    if (!project || !context) return;
    reset();
    linked=true;
    summary.textContent="Project PCB · "+project.filename;
    project.mode(true);
    void load(project.pcb,project.filename,project.selection().net);
  }
  // Completion can run during resize delivery. Both status and controls
  // change the canvas layout. Recheck the load revision after the frame.
  const nextFrame=()=>new Promise<void>(done=>requestAnimationFrame(()=>done()));
  async function load(blob:Blob,label:string,net?:string) {
    const token=++revision;
    loading=true;
    message.title=message.textContent="Loading board…";
    try {
      if (blob.size>16*1024*1024) throw Error("Preview limit is 16 MiB");
      const bytes=new Uint8Array(await blob.arrayBuffer());
      if (token!==revision) return;
      const next=await readScene(bytes,manifest);
      await nextFrame();
      if (token!==revision) return;
      loading=false;
      // Empty-stage gestures have no board to frame. Preserve later inspection views.
      if (!scene) fit();
      scene=next;
      const names=new Set([...scene.pads,...scene.traces,...scene.zones].map(item=>item.net).filter(Boolean));
      highlight.replaceChildren(new Option("All PCB nets",""));
      for (const name of names) highlight.add(new Option(name,name));
      if (!names.size && document.activeElement===highlight) canvas.focus();
      highlight.hidden=!names.size;
      const cleared=selected && !net;
      if (linked) net=project?.selection().net;
      selected=net && names.has(net)?net:undefined;
      highlight.value=selected??"";
      const [x,y,u,v]=scene.bounds;
      const dimensions=[u-x,v-y,scene.thickness].map(n=>Number(n.toFixed(6))).join(" × ");
      source=label;
      message.title=message.textContent=source;
      dimensionsLabel.textContent=dimensions+" mm · "+scene.holes.length+" drills";
      summary.textContent=["Approximate · nominal stack, mask, outer copper, line silk and bodies. Seating unknown.",...scene.warnings,cleared?"Highlight cleared on reopen.":""].join(" ");
      states();
      redraw();
    } catch (error) {
      await nextFrame();
      if (token!==revision) return;
      loading=false;
      message.title=message.textContent=(scene?"Stale · ":"3D unavailable · ")+(error instanceof Error?error.message:"Cannot read board")+(scene?" · Showing "+source:"");
    }
  }
  file.onchange=()=>{
    const board=file.files?.[0];
    file.value="";
    if (!board || !panel.isConnected) return;
    if (linked) {
      reset();
      back.hidden=false;
      project?.mode(false);
    }
    manual=true;
    if (!scene) summary.textContent="Separate PCB";
    void load(board,board.name);
  };
  function move(dx:number,dy:number,pan:boolean) {
    if (pan) {camera.x+=dx;camera.y+=dy;}
    else {
      camera.yaw+=dx*.5;
      camera.tilt=Math.min(180,Math.max(0,camera.tilt+dy*.5));
      if (camera.tilt===90) camera.tilt+=dy<0?-.01:.01;
    }
    redraw();
  }
  // Keep document-level outside-click handling while the scene owns stage gestures.
  let releaseStage: (()=>void)|undefined;
  canvas.oncontextmenu=e=>e.preventDefault();
  canvas.onpointerdown=e=>{
    if ((e.button!==0 && e.button!==2) || !e.isPrimary) return;
    canvas.focus();
    canvas.setPointerCapture(e.pointerId);
    let x=e.clientX,y=e.clientY;
    canvas.onpointermove=event=>{
      if (event.pointerId!==e.pointerId) return;
      move(event.clientX-x,event.clientY-y,e.shiftKey || e.button===2);
      x=event.clientX;y=event.clientY;
    };
    canvas.onlostpointercapture=()=>{canvas.onpointermove=null;};
  };
  panel.onwheel=e=>{
    e.stopPropagation();
    if (e.target!==canvas || e.ctrlKey) return;
    e.preventDefault();
    zoom(e.deltaY<0?1.25:.8);
    redraw();
  };
  function handleKey(e:KeyboardEvent) {
    if (e.key==="Escape") {
      e.preventDefault();
      select("");
      highlight.value="";
      canvas.focus();
      redraw();
      return true;
    }
    // Leave native option navigation and typeahead to the selector.
    if (e.target===highlight) return true;
    if (e.key==="/") {
      e.preventDefault();
      (open.disabled?canvas:highlight.hidden?open:highlight).focus();
      return true;
    }
    if (e.key.startsWith("Arrow")) move(e.key==="ArrowLeft"?-20:e.key==="ArrowRight"?20:0,
      e.key==="ArrowUp"?-20:e.key==="ArrowDown"?20:0,e.shiftKey);
    else if (e.key==="+" || e.key==="=") zoom(1.25);
    else if (e.key==="-") zoom(.8);
    else if (e.key==="0") fit();
    else return false;
    e.preventDefault();
    redraw();
    return true;
  }
  return {
    load,reset,
    get manual() { return manual && panel.isConnected; },
    offer(owner?:ProjectScene) {
      project=owner;
      back.hidden=!owner;
    },
    sync() {
      if (!linked || !scene) return;
      const net=project?.selection().net;
      highlight.value=net??"";
      selected=highlight.value||undefined;
      redraw();
    },
    handleKey,
    available:!!context,
    open:()=>open.click(),
    focus:()=>canvas.focus({preventScroll:true}),
    mount(stage:HTMLElement,owner?:ProjectScene,reason?:string) {
      project=owner;
      if (project) showProject();
      else if (reason && context) summary.textContent=reason;
      releaseStage?.();
      const drag = stage.onpointerdown;
      stage.onpointerdown=null;
      releaseStage=()=>{if (!stage.onpointerdown) stage.onpointerdown=drag;};
      stage.append(panel);
      observer.observe(canvas);
      redraw();
    },
    detach() {
      if (loading || project) reset();
      project=undefined;
      releaseStage?.();
      releaseStage=undefined;
      observer.disconnect();
      panel.remove();
    },
  };
}
