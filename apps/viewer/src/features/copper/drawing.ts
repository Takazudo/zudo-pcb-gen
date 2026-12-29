import type { Copper } from "../../../../../packages/connectivity/index.ts";
import type { Layout } from "../../../../../packages/board-generator/index.ts";
import type { editRoute } from "./routing.ts";
import type { Shape } from "../../../../../packages/connectivity/geometry.ts";

const unit = 2_000_000;
export const groupColor = (group:number)=>group===1?"#ffe477":group===2?"#ff91c7":
  "hsl("+Math.round((group*137.5)%360)+" 85% 74%)";
const ns = "http://www.w3.org/2000/svg";
export const centre = (s:Shape) => [(s.left+s.right)/2/unit,(s.top+s.bottom)/2/unit] as const;

export function draw(s: Shape, color: string) {
  const node = document.createElementNS(ns,"path");
  const points = s.points.map(p=>p.x/unit+","+p.y/unit);
  if (points.length===1) points.push(points[0]!);
  node.setAttribute("d","M"+points.join(" L")+(s.closed?" Z":""));
  node.setAttribute("stroke",color);
  node.setAttribute("stroke-width",String(2*s.radius/unit));
  node.setAttribute("stroke-linejoin","round");
  node.setAttribute("stroke-linecap","round");
  node.setAttribute("fill-rule","evenodd");
  node.setAttribute("fill",s.closed?color:"none");
  return node;
}

export const label = (item: Copper) => item.kind==="pad" ? item.ref+"."+item.pin :
  item.kind[0]!.toUpperCase()+item.kind.slice(1);
export function location(item: Copper) {
  return label(item)+" · "+item.layers.join(" / ")+" · "+centre(item.shape).map(n=>n.toFixed(2)).join(", ")+" mm";
}

export function drawing(svg: SVGSVGElement) {
  let x = 0, y = 0, width = 1, height = 1, zoom = 1;
  function update() {
    svg.setAttribute("viewBox",[x-width/(2*zoom),y-height/(2*zoom),width/zoom,height/zoom].join(" "));
  }
  function fit(items: Copper[], layout?:Layout) {
    const extent = items.reduce((b,{shape:s})=>({
      left:Math.min(b.left,s.left),right:Math.max(b.right,s.right),
      top:Math.min(b.top,s.top),bottom:Math.max(b.bottom,s.bottom),
    }),{left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity});
    if (items.length) {
      x = (extent.left+extent.right)/(2*unit); y = (extent.top+extent.bottom)/(2*unit);
      width = (extent.right-extent.left)/unit*1.16; height = (extent.bottom-extent.top)/unit*1.16;
    }
    if (layout) {
      const {start,end}=layout.outline;
      x=(Number(start[0])+Number(end[0]))/2; y=(Number(start[1])+Number(end[1]))/2;
      width=(Number(end[0])-Number(start[0]))*1.13; height=(Number(end[1])-Number(start[1]))*1.13;
    }
    zoom = 1;
    update();
  }
  function locate(item:Copper) {
    [x,y] = centre(item.shape);
    zoom = Math.max(zoom,2);
    update();
  }
  function scale(factor:number, cursor?: WheelEvent) {
    const old = zoom;
    zoom = Math.min(64,Math.max(.25,zoom*factor));
    const matrix = svg.getScreenCTM();
    if (cursor && matrix) {
      const p = new DOMPoint(cursor.clientX,cursor.clientY).matrixTransform(matrix.inverse());
      x += (p.x-x)*(1-old/zoom); y += (p.y-y)*(1-old/zoom);
    }
    update();
  }
  svg.onwheel = event => { event.preventDefault(); scale(event.deltaY<0?1.25:0.8,event); };
  svg.onkeydown = event => {
    const d = event.key;
    if (!d.startsWith("Arrow")) return;
    event.preventDefault();
    x += (d==="ArrowLeft"?-1:d==="ArrowRight"?1:0)*width/(zoom*10);
    y += (d==="ArrowUp"?-1:d==="ArrowDown"?1:0)*height/(zoom*10);
    update();
  };
  let drag: { x:number;y:number;cx:number;cy:number;id:number } | undefined;
  let moved = false;
  svg.onpointerdown = e => {
    if (e.button!==0) return;
    moved = false;
    drag = {x,y,cx:e.clientX,cy:e.clientY,id:e.pointerId};
  };
  svg.onpointermove = e => {
    if (e.pointerId!==drag?.id || !(e.buttons&1)) return;
    const dx = e.clientX-drag.cx, dy = e.clientY-drag.cy;
    if (!moved && Math.hypot(dx,dy)<4) return;
    moved = true;
    svg.setPointerCapture(e.pointerId);
    const ratio = svg.getScreenCTM()!.a;
    x = drag.x - dx/ratio; y = drag.y - dy/ratio;
    update();
  };
  svg.onpointerup = svg.onpointercancel = () => { drag=undefined; };

  let keyboardTarget: {item:Copper; node:SVGGElement} | undefined;
  function paint(items:Copper[], hidden:Set<string>, net:string, path:Set<string> | undefined,
                 isolated:boolean, selected:string, cut:string, groups:Map<string,number>,
                 pick:(item:Copper,menu?:MouseEvent)=>void, related:readonly string[]=[]) {
    keyboardTarget = undefined;
    const active = (i:Copper)=>path ? path.has(i.id) : !!net && i.net===net;
    const order = (i:Copper)=>(active(i)?10:0)+(i.kind==="pour"?0:i.kind==="pad"?2:i.kind==="via"?3:1);
    const fragment = document.createDocumentFragment();
    for (const i of items.filter(i=>i.id!==cut && (!isolated || active(i)) &&
        i.layers.some(l=>!hidden.has(l))).sort((a,b)=>order(a)-order(b))) {
      const g = document.createElementNS(ns,"g");
      const title = document.createElementNS(ns,"title");
      const group = groups.get(i.id);
      title.textContent = (i.net||"Unassigned")+" · "+location(i)+(group?" · Group "+group:"");
      g.append(title);
      const tint = i.layers.length>1 ? "#c2b7db" : i.layers[0]==="F.Cu"?"#ff977c":
        i.layers[0]==="B.Cu"?"#77bdff":"#c799f0";
      const probed = i.id===selected || related.includes(i.id);
      const color = group ? groupColor(group) : probed?"#77e2c4":active(i)?"#ffe477":tint;
      g.append(draw(i.shape,color));
      if (i.bore) g.append(draw(i.bore,"#0d1620"));
      g.setAttribute("opacity",String((active(i)?1:0.42)*(i.kind==="pour"?0.55:1)));
      if (i.net) {
        g.dataset.part = i.kind;
        if (group) g.dataset.group = String(group);
        // The selection can survive a layer toggle without being painted.
        // Keep the first rendered active item unless the selection itself appears.
        if (i.id===selected || (!keyboardTarget && active(i))) keyboardTarget = {item:i,node:g};
        if (probed) g.dataset.selected = i.id;
        g.onclick = () => { if (!moved) pick(i); };
        g.oncontextmenu = event => { event.preventDefault(); pick(i,event); };
      }
      fragment.append(g);
    }
    svg.replaceChildren(fragment);
  }
  // Only the generated RC example has an editable layout. The annotations
  // never enter the inspection graph or intercept hit testing.
  function annotate(layout:Layout|undefined, pads:Copper[], hidden:Set<string>, edit?:ReturnType<typeof editRoute>) {
    svg.onclick=null;
    svg.querySelectorAll(".proposal,.substrate").forEach(node=>node.remove());
    svg.classList.toggle("routing",!!edit);
    if (!layout) return;
    function layer(name:string) {
      const g=document.createElementNS(ns,"g");
      g.setAttribute("pointer-events","none");
      g.setAttribute("class",name);
      return g;
    }
    const base=layer("substrate"), overlay=layer("proposal");
    svg.prepend(base);
    svg.append(overlay);
    function shape(parent:SVGGElement,tag:string,attrs:Record<string,string|number>) {
      const node=document.createElementNS(ns,tag);
      for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,String(v));
      parent.append(node);
      return node;
    }
    const {start,end}=layout.outline;
    shape(base,"rect",{x:start[0],y:start[1],width:Number(end[0])-Number(start[0]),
      height:Number(end[1])-Number(start[1]),fill:"#112d32",stroke:"#476569","stroke-width":.08});
    const middle=(Number(start[0])+Number(end[0]))/2;
    // Small grid marks are 1 mm apart, twice the pointer snap.
    const dots=[];
    for (let px=Number(start[0])+1;px<Number(end[0]);px++)
      for (let py=Number(start[1])+1;py<Number(end[1]);py++) dots.push("M"+px+" "+py+"h0");
    shape(base,"path",{d:dots.join(""),stroke:"#335258","stroke-width":.087,"stroke-linecap":"round"});
    if (!hidden.has("F.Cu")) for (const pad of pads) {
      const [px,py]=centre(pad.shape);
      const left=px<middle;
      const text=shape(base,"text",{transform:"translate("+(px+(left?-1:1))+" "+(py+.26)+") scale(.05)",
        "text-anchor":left?"end":"start",class:pad.net===edit?.from.net?"active":""});
      text.textContent=label(pad);
    }
    if (!edit) return;
    svg.onclick=e=>{
      const m=svg.getScreenCTM();
      if (m && !moved && e.target===svg && hidden.size<2) {
        const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(m.inverse());
        edit.point(p.x,p.y);
      }
    };
    type Pair = readonly [string,string];
    function line(a:Pair,b:Pair,copper:string,width:string,dash:string) {
      if (hidden.has(copper)) return;
      shape(overlay,"line",{x1:a[0],y1:a[1],x2:b[0],y2:b[1],stroke:copper==="F.Cu"?"#77e2c4":"#77bdff",
        "stroke-linecap":"round","stroke-width":width,"stroke-dasharray":dash});
    }
    function via(at:Pair,size:string,drill:string) {
      if (hidden.size<2) shape(overlay,"circle",{cx:at[0],cy:at[1],r:(Number(size)+Number(drill))/4,
        fill:"#0d1620",stroke:"#ddbcff","stroke-width":(Number(size)-Number(drill))/2});
    }
    const pos=(p:Copper):Pair=>[String(centre(p.shape)[0]),String(centre(p.shape)[1])];
    const next=edit.proposal;
    if (next) {
      for (const s of next.segments.slice(layout.segments.length)) line(s.start,s.end,s.layer,s.width,"none");
      for (const v of next.vias.slice(layout.vias.length)) via(v.at,v.diameter,v.drill);
    } else {
      let a=pos(edit.from), copper="F.Cu";
      for (const b of edit.bends) {
        line(a,b.at,copper,"0.16",".28 .24");
        if (b.via) {
          via(b.at,"0.8","0.4");
          copper=copper==="F.Cu"?"B.Cu":"F.Cu";
        }
        a=b.at;
      }
      line(a,pos(edit.to),copper,"0.07",".18 .24");
    }
  }
  return { fit,scale,locate,paint,annotate,target:()=>keyboardTarget };
}
