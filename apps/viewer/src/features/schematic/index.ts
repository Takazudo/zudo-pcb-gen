import type { ObjectId } from "../../../../../packages/contracts/index.ts";
import type { Net } from "../../../../../packages/ui/project.ts";
import { bundles, circuitPages, layout, type CircuitSheet, type Signal } from "../../../../../packages/schematic-layout/index.ts";

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string,string|number>, text = "") {
  const el = document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,String(value));
  if (text) el.textContent = text;
  return el;
}

function page(width:number,height:number) {
  const sheet = svg("svg",{class:"zpg-schematic",viewBox:"0 0 "+width+" "+height, "aria-label":"Schematic"});
  // A rectangular focus outline around a branched wire resembles a second
  // conductor. Mark its terminal circles instead.
  sheet.append(svg("style",{},`
    .zpg-schematic [data-circuit-net]:focus { outline:none }
    .zpg-schematic [data-circuit-net]:focus [data-contact] circle:first-of-type {
      stroke:white; stroke-width:2px; r:6px;
    }
    .zpg-schematic [data-circuit-net]:active { opacity:.8 }
  `));
  return sheet;
}

// Text is always inert, with a bounded advance even for fallback fonts.
// Keep full labels in the title and accessible name.
function label(x:number,y:number,value:string,width:number,size=15,anchor="start",color="#eef6f7") {
  const limit = Math.floor(width/(size*.62));
  const chars = Array.from(value);
  const text = chars.length <= limit ? value : chars.slice(0,limit-4).join("")+"…"+chars.slice(-3).join("");
  const el = svg("text",{x,y,"text-anchor":anchor,"aria-label":value,
    textLength:Math.min(width,Array.from(text).length*size*.61),lengthAdjust:"spacingAndGlyphs"},text);
  el.style.fontSize = size+"px";
  el.style.fill = color;
  el.append(svg("title",{},value));
  return el;
}

function target(net: Signal, selected?: ObjectId) {
  const group = svg("g",{"data-net":net.id,"aria-label":net.name,
    "aria-pressed":String(net.id === selected),role:"button",tabindex:0});
  group.style.setProperty("--layer","var(--accent, #77e2c4)");
  group.append(svg("title",{},net.name));
  return group;
}

function stroke(d:string,width=2,color="currentColor") {
  return svg("path",{d,fill:"none",stroke:color,"stroke-width":width,"stroke-linejoin":"round"});
}

// Drawing v1 carries pin labels, no symbol identities. Never guess electrical
// equivalence from punctuation in a label. Wrap at four ports per line.
export function renderDrawing(nets: readonly Net[], selected: ObjectId | undefined, isolated: boolean) {
  const result = page(640,400);
  let y = 18;
  // Keep the entire selected net visible even at the 128 × 64 input limit.
  // Use the shell's normal selection action to turn pages. No extra UI state
  // can outlive a refresh, or desynchronise the inspector and the drawing.
  const pages: Net[][] = [[]];
  let linesUsed = 0;
  for (const {members} of bundles(nets)) for (const net of members) {
    if (isolated && selected && selected !== net.id) continue;
    const lines = Math.ceil(net.pins.length/4);
    if (linesUsed+lines>16) { pages.push([]); linesUsed=0; }
    pages.at(-1)!.push(net);
    linesUsed += lines;
  }
  const index = Math.max(0,pages.findIndex(list => list.some(net => net.id===selected)));
  if (pages.length>1) {
    const link = (net:Net,x:number,text:string) => {
      const button = target(net);
      button.setAttribute("aria-label",text+" · select "+net.name);
      button.append(svg("rect",{x,y,width:168,height:40,rx:5,fill:"var(--panel)",stroke:"var(--line)"}),
        label(x+84,y+26,text,150,16,"middle","currentColor"));
      result.append(button);
    };
    if (index>0) link(pages[index-1]!.at(-1)!,24,"‹ Previous net");
    if (index+1<pages.length) link(pages[index+1]![0]!,448,"Next net ›");
    result.append(label(320,y+26,"Sheet "+(index+1)+" / "+pages.length,208,16,"middle"));
    y += 54;
  }
  for (const {bus,members} of bundles(pages[index]!)) {
    const top = y;
    if (bus) {
      result.append(label(30,y+14,bus+"  ·  "+members.length+" signals",520,14,"start","var(--muted)"));
      y += 24;
    }
    for (const net of members) {
      const group = target(net,selected);
      group.setAttribute("data-layer",net.layer);
      group.style.removeProperty("--layer");
      const lines = Math.ceil(net.pins.length/4);
      const height = lines*56;
      const rail = 192;
      if (net.id === selected) group.append(svg("rect",{x:26,y,width:596,height,rx:6,fill:"#293239"}));
      group.append(label(32,y+36,net.name,155,net.name.length>15?13:16,"start","currentColor"));
      if (lines > 1) group.append(stroke("M"+rail+" "+(y+31)+"v"+(56*(lines-1)),2.5));
      for (let line=0;line<lines;line++) {
        const row = net.pins.slice(line*4,line*4+4);
        const cy = y+31+line*56;
        const start = row.length === 1 ? 252 : 248;
        const end = row.length === 1 ? start : 558;
        const wire = "M"+(lines===1 ? start : rail)+" "+cy+"H"+end;
        group.append(stroke(wire,16,"transparent"),stroke(wire,2.5));
        if (line>0 && line<lines-1) group.append(svg("circle",{cx:rail,cy,r:4,fill:"currentColor"}));
        row.forEach((pin,i) => {
          const cx = start + i*(end-start)/Math.max(1,row.length-1);
          const port = svg("g",{"data-port":line*4+i});
          port.append(svg("title",{},pin.label),svg("circle",{cx,cy,r:6,stroke:"currentColor",
            "stroke-width":2.5,fill:"#101924"}),label(cx,cy-12,pin.label,98,pin.label.length>11?13:14,"middle"));
          group.append(port);
        });
      }
      result.append(group);
      y += height+4;
    }
    if (bus) {
      result.append(stroke("M22 "+(top+6)+"h-8V"+(y-8)+"h8",3,"var(--muted)"));
      y += 8;
    }
  }
  result.setAttribute("viewBox","0 0 640 "+Math.max(180,y+14));
  return result;
}

// Structured designs keep each symbol intact, even in a single-net view.
// Disabled terminals stay visible, with no conductor on the hidden side.
function renderPage(sheet:CircuitSheet,selected:ObjectId|undefined,isolated:boolean,totals:Map<ObjectId,number>) {
  const plan = layout(sheet,isolated ? selected : undefined);
  const result = page(plan.width,plan.height);
  const ink = "var(--muted, #a5b6c7)";
  for (const {part,rows,top,height} of plan.placements) {
    const body = svg("g",{"data-symbol":part.id});
    const y = rows[0]!.y;
    const center = top+height/2;
    body.append(svg("rect",{x:12,y:top,width:166,height,rx:5,fill:"var(--panel, #19232e)",stroke:"var(--line)"}),
      label(22,center-6,part.ref,108,15),label(22,center+15,part.value,108,13,"start",ink));
    if (part.kind === "resistor" || part.kind === "capacitor") {
      const path = part.kind === "resistor"
        ? "v9h-6v20h12v-20h-6m0 20v9" : "v16h-10h20m0 6h-20h10v16";
      body.append(stroke("M178 "+y+"H144"+path+"H178",2,ink));
    } else if (part.kind === "testpoint") {
      body.append(stroke("M178 "+y+"H151",2,ink),svg("circle",{cx:144,cy:y,r:6,fill:"none",stroke:ink,"stroke-width":2}));
    }
    for (const row of rows) {
      body.append(label(168,row.y-5,row.pin.number,32,11,"end",ink));
      if (isolated && selected && selected !== row.pin.net)
        body.append(svg("circle",{cx:178,cy:row.y,r:3,fill:ink}));
    }
    result.append(body);
  }
  for (const {name,left,right,top} of plan.buses) {
    const bracket = stroke("M"+left+" "+top+"v-5H"+right+"v5",3,ink);
    bracket.append(svg("title",{},name));
    result.append(bracket);
  }
  // Paint from inner to outer columns. A dark clearance under each tap
  // interrupts unrelated trunks at crossings. Only real branches get dots.
  for (const {signal,taps,x,from,to} of plan.wires.toSorted((a,b) => a.x-b.x)) {
    const group = target(signal,selected);
    group.setAttribute("data-circuit-net","");
    const elsewhere = totals.get(signal.id)! - taps.length;
    const nameWidth = elsewhere ? 102 : 156;
    if (from !== to) group.append(stroke("M"+x+" "+from+"V"+to,signal.id === selected ? 3 : 2));
    for (const {pin,y} of taps) {
      const port = svg("g",{"data-contact":pin.id});
      const wire = "M178 "+y+"H"+x;
      port.append(stroke("M184 "+y+"H"+(x-6),9,"#101924"),
        stroke(wire,signal.id === selected ? 3 : 2),
        svg("circle",{cx:178,cy:y,r:4,fill:"currentColor"}),
        label(194,y-6,signal.name,nameWidth,elsewhere ? 16 : 14,"start","currentColor"));
      if (elsewhere) {
        const note = label(352,y-6,"+"+elsewhere,52,13,"end",ink);
        const description = elsewhere+" terminals on other pages";
        note.setAttribute("aria-label",description);
        note.querySelector("title")!.textContent = description;
        port.append(note);
        if (y===to) port.append(stroke("M"+(x-6)+" "+(y-5)+"l6 5 -6 5"));
      }
      if (y>from && y<to) port.append(svg("circle",{cx:x,cy:y,r:4,fill:"currentColor"}));
      group.append(port);
    }
    result.append(group);
  }
  return result;
}

// The host owns a cursor per accepted snapshot. Share it across redraws of
// that snapshot only. All navigation controls stay outside the zoomed SVG.
export type PageCursor = { contact?:ObjectId | undefined; anchor?: ObjectId; revealSelection?: boolean };

export function renderCircuit(sheet:CircuitSheet,selected?:ObjectId,isolated=false,cursor:PageCursor={},selectedPart?:ObjectId) {
  // A selection can remain in the inspector while browsing a different
  // page. Only an explicit probe may override a surviving page anchor.
  const reveal = cursor.revealSelection;
  delete cursor.revealSelection;
  const pages = circuitPages(sheet,isolated ? selected : undefined);
  const totals = new Map<ObjectId,number>();
  for (const part of sheet.parts) for (const pin of part.pins)
    totals.set(pin.net,(totals.get(pin.net) ?? 0)+1);
  function draw(page:CircuitSheet) {
    const drawing=renderPage(page,selected,isolated,totals);
    for (const pin of drawing.querySelectorAll<SVGElement>("[data-contact]"))
      if (pin.dataset.contact===cursor.contact) pin.dataset.probed="true";
    if (selectedPart) for (const symbol of drawing.querySelectorAll<SVGElement>("[data-symbol]"))
      if (symbol.dataset.symbol===selectedPart) symbol.dataset.probed="true";
    return drawing;
  }
  if (pages.length<2) return draw(pages[0] ?? sheet);

  const frame = document.createElement("div");
  frame.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;display:grid;grid-template-rows:auto minmax(0,1fr)";
  const controls = document.createElement("div");
  controls.style.cssText = "display:flex;gap:var(--gap);padding:var(--gap);background:var(--panel)";
  controls.setAttribute("role","group");
  controls.setAttribute("aria-label","Schematic pages");
  controls.onpointerdown = e => e.stopPropagation();
  controls.onwheel = e => e.stopPropagation();
  const viewport = document.createElement("div");
  viewport.style.cssText = "overflow:hidden;min-width:0;min-height:0";
  frame.append(controls,viewport);
  const previous = document.createElement("button");
  previous.textContent = "‹";
  previous.setAttribute("aria-label","Previous schematic page");
  const next = document.createElement("button");
  next.textContent = "›";
  next.setAttribute("aria-label","Next schematic page");
  const picker = document.createElement("select");
  picker.setAttribute("aria-label","Schematic page");
  picker.style.cssText = "flex:1;min-width:0;font:inherit;color:inherit;background:var(--panel)";
  picker.onkeydown = e => e.stopPropagation();
  const hasSelection = (p:CircuitSheet) => p.nets.some(net=>net.id===selected);
  pages.forEach((p,i) => {
    const names = p.parts.map(part => part.ref).join(", ");
    picker.add(new Option((i+1)+" / "+pages.length+" · "+names+(hasSelection(p)?" • selected net":""),String(i)));
  });
  const legend = document.createElement("small");
  legend.textContent = "+ other pins";
  legend.title = "Number of terminals on other pages of the same net";
  legend.style.alignSelf = "center";
  for (const button of [previous,next]) {
    button.type = "button";
    button.style.minWidth = "var(--control)";
  }
  controls.append(previous,picker,next,legend);
  function show(index:number) {
    const active = pages[index]!;
    const drawing = draw(active);
    drawing.style.transform = viewport.querySelector("svg")?.style.transform ?? "";
    viewport.replaceChildren(drawing);
    cursor.anchor = active.parts[0]!.pins[0]!.id;
    picker.selectedIndex = index;
    if ((index===0 && document.activeElement===previous) ||
        (index===pages.length-1 && document.activeElement===next)) picker.focus({preventScroll:true});
    previous.disabled = index===0;
    next.disabled = index===pages.length-1;
  }
  previous.onclick = () => show(picker.selectedIndex-1);
  next.onclick = () => show(picker.selectedIndex+1);
  picker.onchange = () => show(picker.selectedIndex);
  let index = pages.findIndex(p => p.parts.some(part => part.pins.some(pin => pin.id===cursor.anchor)));
  if (selected && (index<0 || (reveal && !hasSelection(pages[index]!))))
    index = pages.findIndex(hasSelection);
  show(Math.max(0,index));
  return frame;
}
