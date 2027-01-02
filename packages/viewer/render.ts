import { rounded } from "../connectivity/geometry.ts";
import type { View as ProjectView } from "../project/view.ts";
import type { XYZ } from "../scene/index.ts";
import { draw } from "../../apps/viewer/src/features/copper/drawing.ts";
import { paint, type Camera, type Surface } from "../../apps/viewer/src/features/scene/render.ts";
import { renderCircuit, type PageCursor } from "../../apps/viewer/src/features/schematic/index.ts";
import type { Board, Probe } from "./probe.ts";

const mm = (n:number) => n / 1e6;
const point = ([x,y]:[number,number]) => ({x,y});
function svg<K extends keyof SVGElementTagNameMap>(tag:K, attrs:Record<string,number|string>) {
  const node = document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
  return node;
}
function target(node:SVGElement, id:string, label:string, selected:boolean) {
  node.dataset.pick = id;
  node.setAttribute("role","button");
  node.setAttribute("tabindex","0");
  node.setAttribute("aria-label",label);
  node.setAttribute("aria-pressed",String(selected));
  const title = svg("title",{});
  title.textContent = label;
  node.append(title);
}

export function schematic(data:ProjectView, sheet:ProjectView["sheets"][number], selected:Probe, cursor:PageCursor) {
  const parts = sheet.parts.map(key => {
    const p = data.parts.find(p => p.id === key)!;
    return { ...p, ref:data.boards.length>1 ? p.ref+" · "+(p.board ?? p.id) : p.ref,
      pins:p.pins.map(pin => ({...pin, net:pin.signal})) };
  });
  const used = new Set(parts.flatMap(p => p.pins.map(t => t.net)));
  const nets = data.signals.filter(n => used.has(n.id));
  const signal = nets.find(n => selected.net && n.nets.includes(selected.net.id));
  cursor.contact = selected.pin?.id;
  return renderCircuit({parts,nets},signal?.id,false,cursor,selected.part?.id);
}

export function pcb(data:ProjectView, board:Board, selected:Probe, hidden:Set<string>, path:string[]) {
  const [x,y] = board.start, w = board.end[0]-x, h = board.end[1]-y;
  const drawing = svg("svg",{viewBox:[x-w*.06,y-h*.06,w*1.12,h*1.12].map(mm).join(" "),
    "aria-label":"PCB · "+mm(w)+" × "+mm(h)+" mm"});
  drawing.append(svg("rect",{x:mm(x),y:mm(y),width:mm(w),height:mm(h),
    fill:"#103936",stroke:"#508880","stroke-width":.1}));
  const order = (c:Board["copper"][number]) => c.kind==="track" ? c.layer==="B.Cu" ? 0 : 1 : 2;
  for (const c of board.copper.toSorted((a,b)=>order(a)-order(b))) {
    const layer = c.kind==="track" ? c.layer : c.kind==="pad" ? "F.Cu" : "via";
    if (hidden.size===2 || hidden.has(layer)) continue;
    const exact = c===selected.item || selected.pads.includes(c.id);
    const active = path.includes(c.id);
    const color = exact ? "#77e2c4" : active ? "#fff" : selected.net?.id===c.net ? "#ffe477" :
      layer==="via" ? "#c2b7db" : layer==="F.Cu" ? "#ff977c" : "#77bdff";
    const group = svg("g",{"data-kind":c.kind,"data-side":layer});
    target(group,c.id,c.id+" · "+c.net,exact);
    if (active) group.dataset.path="true";
    if (c.kind==="track") group.append(svg("line",{x1:mm(c.start[0]),y1:mm(c.start[1]),
      x2:mm(c.end[0]),y2:mm(c.end[1]),stroke:color,"stroke-linecap":"round","stroke-width":mm(c.width)}));
    else if (c.kind==="via" || c.shape==="circle") {
      // A zero-length stroked path has an empty DOM box in Chromium.
      const at={cx:mm(c.at[0]),cy:mm(c.at[1])};
      group.append(svg("circle",{...at,r:mm(c.kind==="via"?c.diameter:c.width)/2,fill:color}));
      if (c.kind==="via") group.append(svg("circle",{...at,r:mm(c.drill)/2,fill:"#0d1620"}));
    } else group.append(draw(rounded(point(c.at),c.width,c.height,c.angle,0),color));
    // CSS pixel outlines in an SVG measured in mm can cover a whole pad.
    // Size the focus ring in screen pixels, outside the actual hit target.
    group.onfocus=()=>{
      const gap=4/(group.getScreenCTM()?.a || 1);
      const box=group.getBBox();
      group.append(svg("rect",{class:"zpg-ring",x:box.x-gap,y:box.y-gap,width:box.width+2*gap,height:box.height+2*gap,
        fill:"none",stroke:"#ffe196","stroke-width":2,"vector-effect":"non-scaling-stroke","pointer-events":"none"}));
    };
    group.onblur=()=>group.querySelector(".zpg-ring")?.remove();
    drawing.append(group);
  }
  const refs=svg("g",{"pointer-events":"none",fill:"#fff","text-anchor":"middle","dominant-baseline":"central"});
  drawing.append(refs);
  const labels=board.models.flatMap(model=>{
    const part=data.parts.find(p=>p.id===model.part && p.board===board.id);
    if (!part) return [];
    const text=svg("text",{"data-ref":part.id});
    text.textContent=part.ref;
    text.style.font="bold 14px monospace";
    refs.append(text);
    // A missing-model placeholder can be much smaller than the pads.
    const [w,h]=model.size;
    const rotated=model.angle%180000000!==0;
    let halfWidth=mm(rotated?h:w)/2, halfHeight=mm(rotated?w:h)/2;
    for (const pad of board.copper) {
      if (pad.kind!=="pad" || !part.pins.some(p=>p.id===pad.pin)) continue;
      const turned=pad.angle%180000000!==0;
      halfWidth=Math.max(halfWidth,mm(Math.abs(pad.at[0]-model.at[0])+(turned?pad.height:pad.width)/2));
      halfHeight=Math.max(halfHeight,mm(Math.abs(pad.at[1]-model.at[1])+(turned?pad.width:pad.height)/2));
    }
    return [{model,text,halfWidth,halfHeight}];
  });
  // Work in board mm, keeping type and gaps in screen pixels. Reconsider
  // crowded labels at each zoom level. Never cover a visible conductor.
  let previous=0;
  function repaint() {
    const scale=drawing.getScreenCTM()?.a;
    if (!scale || scale===previous || !labels.length) return;
    previous=scale;
    const occupied=Array.from(drawing.querySelectorAll<SVGGElement>("g[data-kind]"),group=>{
      const box=group.getBBox();
      const stroke=Number(group.querySelector("line,path")?.getAttribute("stroke-width") ?? 0)/2;
      return new DOMRect(box.x-stroke,box.y-stroke,box.width+2*stroke,box.height+2*stroke);
    });
    for (const {text} of labels) text.style.visibility="hidden";
    // Keep generous gaps first, then fit the remaining labels more tightly.
    for (const pixels of [6,2]) for (const {model,text,halfWidth,halfHeight} of labels) {
      if (text.style.visibility==="visible") continue;
      const gap=pixels/scale;
      const [cx,cy]=model.at.map(mm) as [number,number];
      const box=text.getBBox(), dx=box.width/(2*scale)+gap, dy=box.height/(2*scale)+gap;
      const sx=halfWidth+dx+1/scale, sy=halfHeight+dy+1/scale;
      for (const [a,b] of [[0,-sy],[0,sy],[-sx,0],[sx,0],[0,-sy-2*dy],[0,sy+2*dy]] as const) {
        const u=cx+a,v=cy+b;
        if (u-dx<mm(x) || v-dy<mm(y) || u+dx>mm(x+w) || v+dy>mm(y+h) ||
            occupied.some(r=>u+dx>r.left && u-dx<r.right && v+dy>r.top && v-dy<r.bottom)) continue;
        text.setAttribute("transform",`translate(${u} ${v}) scale(${1/scale})`);
        text.style.visibility="visible";
        occupied.push(new DOMRect(u-dx,v-dy,2*dx,2*dy));
        break;
      }
    }
  }
  const hiddenRefs=()=>labels.filter(({text})=>text.style.visibility!=="visible").length;
  return {drawing,refs,repaint,hiddenRefs,total:labels.length};
}

// The guide is deliberately normalized per axis. Draw all wires below all
// labels and terminals, and keep the label background out of hit testing.
export function guides(stage:HTMLElement, data:ProjectView, board:Board, selected:Probe) {
  const drawing = svg("svg",{viewBox:"0 0 720 480","aria-label":"Logical guides · normalized"});
  const fill="#103936";
  const frame=svg("rect",{x:40,y:40,width:640,height:400,rx:20,fill,stroke:"#508880"});
  drawing.append(frame);
  const pads = board.copper.filter(c => c.kind==="pad");
  const axis = (i:0|1,span:number) => {
    const coords = pads.map(c=>c.at[i]);
    const min = Math.min(...coords), range = Math.max(...coords)-min;
    return (n:number) => 100+span*(range ? (n-min)/range : .5);
  };
  const x=axis(0,520), y=axis(1,280);
  const labels=svg("g",{}), terminals=svg("g",{});
  const captions:{label:SVGTextElement; cy:number}[]=[];
  const segments:{cx:number;cy:number;dx:number;dy:number}[]=[];
  for (const net of board.nets) {
    const members = pads.filter(c=>c.net===net.id);
    const points=members.map(c=>({x:x(c.at[0]),y:y(c.at[1])}));
    for (let i=1;i<points.length;i++) {
      const a=points[i-1]!,b=points[i]!;
      segments.push({cx:(a.x+b.x)/2,cy:(a.y+b.y)/2,dx:b.x-a.x,dy:b.y-a.y});
    }
    const wire = svg("polyline",{points:points.map(p=>p.x+","+p.y).join(" "),
      fill:"none",stroke:net.id===selected.net?.id?"#ffe477":"#77e2c4","stroke-width":6});
    target(wire,net.id,net.id,net.id===selected.net?.id);
    drawing.append(wire);
    for (const c of members) {
      const part = data.parts.find(p=>p.pins.some(t=>t.id===c.pin))!;
      const name = part.ref+"."+part.pins.find(t=>t.id===c.pin)!.number;
      const group=svg("g",{transform:"translate("+x(c.at[0])+" "+y(c.at[1])+")"});
      const active=selected.pads.includes(c.id);
      target(group,c.id,name,active);
      group.append(svg("circle",{r:11,fill,stroke:active?"#77e2c4":"#edc383","stroke-width":6}));
      terminals.append(group);
      if (board.models.length<=12) {
        const label=svg("text",{x:x(c.at[0]),y:0,"text-anchor":"middle",
          fill:"#eef6f7"});
        label.textContent=name;
        label.dataset.pick=c.id;
        labels.append(label);
        captions.push({label,cy:y(c.at[1])});
      }
    }
  }
  const masks=svg("g",{"pointer-events":"none",fill,"aria-hidden":"true",class:"zpg-masks"});
  drawing.append(masks,labels,terminals);
  stage.append(drawing);
  // Measure the actual font in SVG units. Keep each label centred on its
  // terminal and try successively more distant rows above and below it.
  // Reserve the whole caption including padding and avoid each wire stroke.
  const occupied=pads.map(c=>({x:x(c.at[0])-16,y:y(c.at[1])-16,width:32,height:32}));
  let top=40,bottom=440;
  const measured=captions.map(c=>({...c,box:c.label.getBBox()}));
  for (const {label,cy,box} of measured) {
    const left=box.x-3,width=box.width+6,height=box.height+4;
    // Separating axes for a segment and the caption expanded by half
    // the stroke width. Check horizontal, vertical and segment normal.
    const w=width/2+3,h=height/2+3;
    const crossesWire=(yPos:number)=>segments.some(({cx,cy,dx,dy})=>{
      const u=left+width/2-cx,v=yPos+height/2-cy;
      return Math.abs(u)<=w+Math.abs(dx)/2 && Math.abs(v)<=h+Math.abs(dy)/2 &&
        Math.abs(u*dy-v*dx)<=w*Math.abs(dy)+h*Math.abs(dx);
    });
    let row=0, yPos:number;
    do {
      const gap=19+Math.floor(row/2)*(height+3);
      yPos=cy+(row++%2 ? gap : -gap-height);
    } while (crossesWire(yPos) || occupied.some(r=>left<=r.x+r.width && left+width>=r.x &&
      yPos<=r.y+r.height && yPos+height>=r.y));
    const rect={x:left,y:yPos,width,height};
    occupied.push(rect);
    label.setAttribute("y",String(yPos+2-box.y));
    masks.append(svg("rect",rect));
    top=Math.min(top,yPos-12);
    bottom=Math.max(bottom,yPos+height+12);
  }
  frame.setAttribute("y",String(top));
  frame.setAttribute("height",String(bottom-top));
  drawing.setAttribute("viewBox",[0,top-40,720,bottom-top+80].join(" "));
}

export function localScene(data:ProjectView, board:Board) {
  const [x,y]=board.start, [u,v]=board.end;
  const thickness=mm(board.thickness);
  const traces:Surface["traces"][number][]=[];
  const surface:Surface = {
    thickness,bounds:[mm(x),mm(y),mm(u),mm(v)],
    outline:[[mm(x),mm(y)],[mm(u),mm(y)],[mm(u),mm(v)],[mm(x),mm(v)]],
    zones:[],silk:[],silkPolygons:[],holes:[],pads:[],traces,
    models:board.models.map(model=>{
      const [a,b]=model.at.map(mm) as [number,number];
      const [w,h,d]=model.size;
      const radians=mm(model.angle)*Math.PI/180;
      const cos=Math.cos(radians),sin=Math.sin(radians);
      const vertices=[0,1,3,2,4,5,7,6].map((i):XYZ=>{
        const dx=mm(w)*(i&1?.5:-.5), dy=mm(h)*(i&2?.5:-.5);
        return [a+dx*cos-dy*sin,b+dx*sin+dy*cos,thickness+(i&4?mm(d):0)];
      });
      return {ref:data.parts.find(p=>p.id===model.part)!.ref,anchor:[a,b],side:1,vertices,fallback:model.state!=="envelope"};
    }),
  };
  for (const c of board.copper) {
    if (c.kind==="track") traces.push({...c,start:point(c.start),end:point(c.end),mid:null});
    else if (c.kind==="via") surface.holes.push([mm(c.at[0]),mm(c.at[1]),mm(c.drill),mm(c.drill),0]);
    else surface.pads.push({net:c.net,open:true,side:1,shape:c.shape,
      size:[mm(c.at[0]),mm(c.at[1]),mm(c.width),mm(c.height),mm(c.angle)]});
  }
  return surface;
}

export function markers(board:Board,selected:Probe) {
  return board.copper.filter(c=>c===selected.item || selected.pads.includes(c.id)).map(c=>({
    centre:c.kind==="track" ? {x:(c.start[0]+c.end[0])/2,y:(c.start[1]+c.end[1])/2} : point(c.at),
    layers:c.kind==="via"?["*.Cu"]:[c.kind==="track"?c.layer:"F.Cu"],
  }));
}

export function scene(data:ProjectView, board:Board, selected:Probe, ctx:CanvasRenderingContext2D, camera:Camera) {
  paint(ctx,localScene(data,board),camera,true,true,selected.net?.id,markers(board,selected));
}
