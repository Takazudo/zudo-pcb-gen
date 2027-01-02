import type { InspectionBoard, XY } from "../project/inspection-types.ts";
import type { Transform } from "../project/assembly.ts";
import { placement } from "../scene/assembly.ts";

const mm=(n:number)=>n/1e6;
const point=(p:XY)=>p.map(mm).join(",");
function svg<K extends keyof SVGElementTagNameMap>(tag:K, attrs:Record<string,string|number>={}) {
  const element=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,String(value));
  return element;
}

// Three source points determine the radius and which arc passes through mid.
// A degenerate arc has no supported geometry. Never substitute a chord.
function route(start:XY,mid:XY|null,end:XY) {
  const move="M"+point(start);
  if (!mid) return move+" L"+point(end);
  const ax=mid[0]-start[0], ay=mid[1]-start[1], bx=end[0]-start[0], by=end[1]-start[1];
  const cross=ax*by-ay*bx;
  if (!cross) return "";
  const radius=mm(Math.hypot(ax,ay)*Math.hypot(bx,by)*Math.hypot(ax-bx,ay-by)/(2*Math.abs(cross)));
  return move+" A"+radius+" "+radius+" 0 "+Number(ax*(ax-bx)+ay*(ay-by)>0)+" "+Number(cross>0)+" "+point(end);
}

function edge({kind,points}:InspectionBoard["outlines"][number]) {
  const a=points[0], b=points[1], c=points[2];
  if (!a || !b) return "";
  if (kind==="gr_line") return route(a,null,b);
  if (kind==="gr_arc" && c) return route(a,b,c);
  if (kind==="gr_rect") return "M"+point(a)+" H"+mm(b[0])+" V"+mm(b[1])+" H"+mm(a[0])+" Z";
  if (kind==="gr_poly") return "M"+points.map(point).join(" ")+" Z";
  if (kind==="gr_circle") {
    const r=mm(Math.hypot(a[0]-b[0],a[1]-b[1]));
    const arc=" a"+r+" "+r+" 0 1 0 ";
    return "M"+point(a)+" m"+r+" 0"+arc+(-2*r)+" 0"+arc+(2*r)+" 0";
  }
  return "";
}

function face(width:number,height:number,radius:number,fill:string,offset?:XY|null) {
  return svg("rect",{x:mm((offset?.[0]??0)-width/2),y:mm((offset?.[1]??0)-height/2),
    width:mm(width),height:mm(height),rx:mm(radius),fill});
}

const tint=(layer:string)=>layer==="F.Cu"?"#e77b5d":layer==="B.Cu"?"#559ad8":"#ae83cf";
const transform=(xy:XY,angle:number)=>"translate("+point(xy)+") rotate("+mm(angle)+")";

function silk(parent:SVGGElement,board:InspectionBoard,layer:string) {
  for (const mark of board.silk) {
    if (layer && !mark.layer.startsWith(layer[0]!+".")) continue;
    const color=mark.layer==="F.SilkS"?"var(--ink)":"var(--accent)";
    parent.append(svg(mark.points.length===2?"polyline":"polygon",{
      points:mark.points.map(point).join(" "),fill:mark.solid?color:"none",
      stroke:mark.width?color:"none","stroke-width":mm(mark.width),"fill-rule":"evenodd","pointer-events":"none",
      "data-silk":mark.layer,
    }));
  }
}

export function layoutBoard(board:InspectionBoard,highlight:Set<string>,layer:string,anchors:boolean) {
  const body=svg("g");
  let omitted=0;
  const visible=(layers:string[])=>!layer || layers.includes(layer) || layers.includes("*.Cu");
  const color=(id:string,side:string)=>highlight.has(id)?"var(--focus)":tint(side);
  for (const z of board.zones) {
    if (!visible(z.layers)) continue;
    const group=svg("g",{"data-pick":z.id});
    for (const fill of z.fills) if (visible([fill.layer]))
      group.append(svg("polygon",{points:fill.points.map(point).join(" "),fill:color(z.id,fill.layer),
        opacity:highlight.has(z.id) ? .65 : .25,"fill-rule":"evenodd"}));
    for (const outline of z.outlines)
      group.append(svg("polygon",{points:outline.map(point).join(" "),fill:"none",stroke:color(z.id,layer||z.layers[0]!),
        "stroke-dasharray":".4 .35","stroke-width":.085}));
    body.append(group);
  }
  for (const t of board.traces) {
    if (!visible([t.layer])) continue;
    const d=route(t.start,t.mid,t.end);
    if (!d) {omitted++;continue;}
    body.append(svg("path",{"data-pick":t.id,d,fill:"none",stroke:color(t.id,t.layer),
      "stroke-width":mm(t.width),"stroke-linecap":"round"}));
  }
  for (const v of board.vias) {
    if (!visible(v.layers)) continue;
    const group=svg("g",{"data-pick":v.id,transform:transform(v.at,0)});
    group.append(face(v.diameter,v.diameter,v.diameter/2,color(v.id,"via"),v.drill?.offset));
    if (v.drill) group.append(face(v.drill.width,v.drill.height,Math.min(v.drill.width,v.drill.height)/2,"var(--bg)"));
    body.append(group);
  }
  for (const f of board.footprints) {
    if (anchors && !f.mechanical && visible([f.layer])) body.append(svg("path",{"data-pick":f.id,transform:transform(f.at,f.angle),
      d:"M-.55 0H.75L.38 -.32M0 -.55V.55",fill:"none",stroke:highlight.has(f.id)?"var(--focus)":"var(--accent)","stroke-width":.15}));
    for (const p of f.pads) {
      const copper=p.layers.find(name=>name.endsWith(".Cu") && visible([name]));
      if (!copper && !p.drill) continue;
      const group=svg("g",{"data-pick":p.id,transform:transform(p.at,p.angle)});
      const ratio=p.shape==="oval" || p.shape==="circle" ? .5 : p.shape==="rect"?0:
        p.shape==="roundrect" && p.ratio!==null?Number(p.ratio):NaN;
      // A drill remains visible even if a padstack cannot be represented
      // or if there is no copper flash on the selected layer.
      if (p.shape==="unsupported" && copper) omitted++;
      if (!copper || p.type==="np_thru_hole" || p.shape==="unsupported") {
        if (!p.drill) continue;
        group.setAttribute("stroke",highlight.has(p.id)?"var(--focus)":"var(--muted)");
        group.setAttribute("stroke-width",".1");
      } else if (Number.isFinite(ratio) && ratio>=0 && ratio<=.5)
        group.append(face(p.width,p.height,ratio*Math.min(p.width,p.height),color(p.id,copper),p.drill?.offset));
      else omitted++;
      if (p.drill) group.append(face(p.drill.width,p.drill.height,Math.min(p.drill.width,p.drill.height)/2,"var(--bg)"));
      body.append(group);
    }
  }
  if (anchors && (!layer || layer==="F.Cu" || layer==="B.Cu")) silk(body,board,layer);
  for (const e of board.outlines) {
    const d=edge(e);
    if (!d) {omitted++;continue;}
    body.append(svg("path",{d,stroke:"var(--ink)","stroke-width":.12,fill:"none","pointer-events":"none"}));
  }
  return {body,omitted};
}

// Orthographic wireframe. Use only known planes and native anchors, with
// no inference about body extents, placement, or contact between designs.
export function wireframe(board:InspectionBoard,t:Transform|null,yaw:number,highlight:Set<string>) {
  const world=t?placement(t):([x,y,z]:[number,number,number])=>[x,y,z] as const;
  const cos=Math.cos(yaw), sin=Math.sin(yaw);
  function project(x:number,y:number,z:number) {
    const [u,v,w]=world([x,y,z]);
    return [u*cos-v*sin,(u*sin+v*cos-w)*Math.SQRT1_2] as const;
  }
  const group=svg("g");
  let omitted=0;
  for (const z of board.thickness===null?[0]:[0,mm(board.thickness)]) {
    const [x,y]=project(0,0,z), [a,b]=project(1,0,z), [c,d]=project(0,1,z);
    const matrix=[a-x,b-y,c-x,d-y,x,y];
    const plane=svg("g",{transform:"matrix("+matrix.join(" ")+")"});
    for (const e of board.outlines) {
      const path=edge(e);
      if (path) plane.append(svg("path",{d:path,fill:"none",stroke:"var(--accent)","stroke-width":.2}));
      else omitted++;
    }
    for (const f of board.footprints) {
      if (f.mechanical) {
        for (const p of f.pads) if (p.drill) {
          const hole=face(p.drill.width,p.drill.height,Math.min(p.drill.width,p.drill.height)/2,"none");
          hole.dataset.pick=p.id;
          hole.setAttribute("transform",transform(p.at,p.angle));
          hole.setAttribute("stroke",highlight.has(p.id)?"var(--focus)":"var(--muted)");
          hole.setAttribute("stroke-width",".12");
          plane.append(hole);
        }
        continue;
      }
      if (board.thickness!==null && (f.layer==="F.Cu")!==(z>0)) continue;
      plane.append(svg("path",{"data-pick":f.id,transform:transform(f.at,f.angle),
        d:"M-.5 -.4H.3L.8 0L.3 .4H-.5Z",fill:highlight.has(f.id)?"var(--focus)":tint(f.layer)}));
    }
    silk(plane,board,board.thickness===null?"":z?"F.Cu":"B.Cu");
    group.append(plane);
  }
  return {body:group,omitted};
}

export function drawing(label:string) {
  const image=svg("svg",{"aria-label":label});
  // SVG bounds include the actual curves, correctly transformed in 3D.
  function fit() {
    const bounds=image.getBBox({stroke:true});
    const margin=Math.max(1,Math.max(bounds.width,bounds.height)*.075);
    const width=bounds.width+2*margin, height=bounds.height+2*margin;
    const x=bounds.x-margin, y=bounds.y-margin;
    return (zoom:number,dx:number,dy:number)=>{
      const scale=Math.max(width/Math.max(1,image.clientWidth),height/Math.max(1,image.clientHeight))/zoom;
      image.setAttribute("viewBox",[x+width*(1-1/zoom)/2-dx*scale,y+height*(1-1/zoom)/2-dy*scale,
        width/zoom,height/zoom].join(" "));
    };
  }
  return {image,fit};
}
