import type { Copper } from "../../../../../packages/connectivity/index.ts";
import type { Shape } from "../../../../../packages/connectivity/geometry.ts";

const unit = 2_000_000;
export const groupColor = (group:number)=>group===1?"#ffe477":group===2?"#ff91c7":
  "hsl("+Math.round((group*137.5)%360)+" 85% 74%)";
const ns = "http://www.w3.org/2000/svg";
const centre = (s:Shape) => [(s.left+s.right)/2/unit,(s.top+s.bottom)/2/unit] as const;

function draw(s: Shape, color: string) {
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
  function fit(items: Copper[]) {
    const extent = items.reduce((b,{shape:s})=>({
      left:Math.min(b.left,s.left),right:Math.max(b.right,s.right),
      top:Math.min(b.top,s.top),bottom:Math.max(b.bottom,s.bottom),
    }),{left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity});
    if (items.length) {
      x = (extent.left+extent.right)/(2*unit); y = (extent.top+extent.bottom)/(2*unit);
      width = (extent.right-extent.left)/unit*1.16; height = (extent.bottom-extent.top)/unit*1.16;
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
                 pick:(item:Copper,menu?:MouseEvent)=>void) {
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
      const color = group ? groupColor(group) : i.id===selected?"#77e2c4":active(i)?"#ffe477":tint;
      g.append(draw(i.shape,color));
      if (i.bore) g.append(draw(i.bore,"#0d1620"));
      g.setAttribute("opacity",String((active(i)?1:0.42)*(i.kind==="pour"?0.55:1)));
      if (i.net) {
        g.dataset.part = i.kind;
        if (group) g.dataset.group = String(group);
        // The selection can survive a layer toggle without being painted.
        // Keep the first rendered active item unless the selection itself appears.
        if (i.id===selected || (!keyboardTarget && active(i))) keyboardTarget = {item:i,node:g};
        if (i.id===selected) g.dataset.selected = "true";
        g.onclick = () => { if (!moved) pick(i); };
        g.oncontextmenu = event => { event.preventDefault(); pick(i,event); };
      }
      fragment.append(g);
    }
    svg.replaceChildren(fragment);
  }
  return { fit,scale,locate,paint,target:()=>keyboardTarget };
}
