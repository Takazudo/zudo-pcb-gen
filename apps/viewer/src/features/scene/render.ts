import type { Scene, XYZ } from "../../../../../packages/scene/index.ts";

// Canvas dimensions and adjacent status text can affect the observed
// layout. Coalesce changes and paint after resize delivery has finished.
export function observeSize(redraw:()=>void) {
  let frame:number|undefined;
  const observer=new ResizeObserver(()=>{
    frame ??= requestAnimationFrame(()=>{
      frame=undefined;
      redraw();
    });
  });
  return {
    observe:(target:Element)=>observer.observe(target),
    disconnect() {
      observer.disconnect();
      if (frame!==undefined) cancelAnimationFrame(frame);
      frame=undefined;
    },
  };
}

export const home = () => ({yaw:-9, tilt:28, zoom:1, x:0, y:0});
export type Camera = ReturnType<typeof home>;
type Shape = [number,number,number,number,number];
const radians = (n:number)=>n*Math.PI/180;

export function aperture([x,y,w,h,angle]:Shape,shape="oval") {
  const path = new Path2D();
  const radius = shape==="rect"?0:shape==="roundrect"?Math.min(w,h)/5:Math.min(w,h)/2;
  path.roundRect(-w/2,-h/2,w,h,radius);
  const result = new Path2D();
  result.addPath(path,new DOMMatrix().translate(x,y).rotate(angle));
  return result;
}

export type Marker = {centre:{x:number;y:number};layers:readonly string[]};
type XY = {x:number;y:number};
export type Surface = Pick<Scene,"bounds"|"thickness"|"models"|"outline"|"zones"|"pads"|"silk"|"silkPolygons"|"holes"> & {
  cutouts?:Scene["cutouts"];
  traces:readonly {layer:string;net:string;start:XY;end:XY;mid:XY|null;width:number}[]
};
export function paint(ctx:CanvasRenderingContext2D, scene:Surface, camera:Camera, parts:boolean, mask:boolean, net?:string, markers:readonly Marker[]=[]) {
  const {canvas} = ctx;
  const ratio = Math.min(devicePixelRatio,2);
  const width = canvas.clientWidth, height = canvas.clientHeight;
  canvas.width = width*ratio;
  canvas.height = height*ratio;
  if (!width || !height) return;
  const {bounds:[x0,y0,x1,y1],thickness} = scene;
  const yaw = radians(camera.yaw), tilt = radians(camera.tilt);
  const a = Math.cos(yaw), b = Math.sin(yaw);
  const c = Math.cos(tilt), s = Math.sin(tilt);
  const side = c>=0?1:-1, z = side===1?thickness:0;
  const span = Math.hypot(x1-x0,y1-y0,thickness);
  const scale = camera.zoom*Math.min(.85*width/span,.92*height/span);
  ctx.scale(ratio,ratio);
  ctx.translate(width/2+camera.x,height/2+camera.y);
  ctx.scale(scale,scale);
  function project([x,y,z]:XYZ):XYZ {
    x -= (x0+x1)/2;
    y -= (y0+y1)/2;
    z -= thickness/2;
    const v = b*x+a*y;
    return [a*x-b*y,c*v-s*z,s*v+c*z];
  }
  const face = (vertices:XYZ[],fill:string)=>{
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (const [x,y] of vertices) ctx.lineTo(x,y);
    ctx.closePath();
    ctx.fill();
  };
  function components(layer:number) {
    if (!parts) return;
    const faces = scene.models.filter(model=>model.side===layer).flatMap(model=>{
      const corners = model.vertices.map(project);
      const palette = model.fallback ? ["#f5bf6d66","#ac733d40","#88532840"] : ["#708195","#435568","#324151"];
      return [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]].map((indices,i)=>{
        const points = indices.map(j=>corners[j]!);
        return {points,depth:points.reduce((sum,p)=>sum+p[2],0),color:palette[i<2?0:1+i%2]!};
      });
    });
    for (const f of faces.sort((a,b)=>a.depth-b.depth)) face(f.points,f.color);
  }
  components(-side);
  const outline = new Path2D();
  for (const loop of [scene.outline,...scene.cutouts??[]]) {
    loop.forEach(([x,y],i)=>{
      if (i===0) outline.moveTo(x,y);
      else outline.lineTo(x,y);
      const [u,v] = loop.at(i-1)!;
      const wall = [project([u,v,0]),project([x,y,0]),project([x,y,thickness]),project([u,v,thickness])];
      face(wall,"#967b4b");
    });
    outline.closePath();
  }
  ctx.save();
  const [ox,oy] = project([0,0,z]);
  ctx.transform(a,b*c,-b,a*c,ox,oy);
  paintLayer(ctx,scene,outline,side,mask,net,[b*s*side*thickness/c,a*s*side*thickness/c]);
  ctx.restore();
  components(side);
  for (const {centre,layers} of markers) {
    if (!layers.some(l=>l==="*.Cu" || l==="F&B.Cu" || l===(side===1?"F.Cu":"B.Cu"))) continue;
    const [x,y]=project([centre.x/1e6,centre.y/1e6,z]);
    ctx.beginPath();
    ctx.arc(x,y,9/scale,0,2*Math.PI);
    ctx.lineWidth=2/scale;
    ctx.strokeStyle="#77e2c4";
    ctx.stroke();
  }
  if (!parts) return;
  ctx.scale(1/scale,1/scale);
  ctx.font="bold 12px monospace";
  ctx.textAlign="center";
  ctx.fillStyle="#f3faef";
  ctx.strokeStyle="#092823";
  ctx.lineWidth=3;
  // Reserve screen-space cells so inspection labels never cover drill openings.
  const occupied = new Set<number>();
  const columns = Math.ceil(width/8)+1;
  function region(x:number,y:number,w:number,h:number,reserve:boolean) {
    const left=Math.max(0,Math.floor((x-w/2+width/2+camera.x)/8));
    const top=Math.max(0,Math.floor((y-h/2+height/2+camera.y)/8));
    const right=Math.min(columns-1,Math.floor((x+w/2+width/2+camera.x)/8));
    const bottom=Math.min(Math.ceil(height/8),Math.floor((y+h/2+height/2+camera.y)/8));
    for (let row=top;row<=bottom;row++) for (let col=left;col<=right;col++) {
      const cell=row*columns+col;
      if (reserve) occupied.add(cell);
      else if (occupied.has(cell)) return false;
    }
    return true;
  }
  for (const [x,y,w,h] of scene.holes) {
    const [u,v]=project([x,y,z]);
    const diameter=scale*Math.max(w,h);
    region(u*scale,v*scale,diameter,diameter,true);
  }
  for (const line of scene.silk) if (line.side===side) {
    const [x,y]=project([...line.start,z]),[u,v]=project([...line.end,z]);
    region((x+u)*scale/2,(y+v)*scale/2,(Math.abs(x-u)+line.width)*scale,(Math.abs(y-v)+line.width)*scale,true);
  }
  for (const art of scene.silkPolygons) if (art.side===side) {
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    for (const point of art.points) {
      const [u,v]=project([...point,z]);
      left=Math.min(left,u); right=Math.max(right,u); top=Math.min(top,v); bottom=Math.max(bottom,v);
    }
    region((left+right)*scale/2,(top+bottom)*scale/2,(right-left+art.width)*scale,(bottom-top+art.width)*scale,true);
  }
  const labels = new Set<string>();
  for (const model of scene.models) {
    if (!model.ref || model.side!==side || labels.has(model.ref)) continue;
    labels.add(model.ref);
    const [x,y]=project([...model.anchor,z]);
    const text=model.ref.slice(0,16);
    const w=ctx.measureText(text).width+4;
    for (const [dx,dy] of [[0,-20],[0,20],[-w/2-12,0],[w/2+12,0]] as const) {
      const u=x*scale+dx,v=y*scale+dy;
      if (!region(u,v,w,16,false)) continue;
      region(u,v,w,16,true);
      ctx.strokeText(text,u,v+4);
      ctx.fillText(text,u,v+4);
      break;
    }
  }
}

// Draw in the board frame under the caller's projected face transform.
// rim is the opposite opening projected back onto the visible face.
export function paintLayer(ctx:CanvasRenderingContext2D,scene:Surface,outline:Path2D,side:number,
  mask:boolean,net:string|undefined,rim:[number,number]) {
  const [x0,y0,x1,y1]=scene.bounds;
  ctx.clip(outline,"evenodd");
  const finish=ctx.createLinearGradient(x0,y0,x1,y1);
  finish.addColorStop(0,mask?"#266a5e":"#94794c");
  finish.addColorStop(1,mask?"#10463f":"#665035");
  ctx.fillStyle = finish;
  ctx.fill(outline,"evenodd");
  const layer = side===1?"F.Cu":"B.Cu";
  const copper = (name:string)=>net && net===name?"#fff280":mask?"#329785":"#e69758";
  for (const zone of scene.zones) if (!zone.keepout) for (const fill of zone.fills) {
    if (fill.layer!==layer) continue;
    ctx.beginPath();
    for (const p of fill.points) ctx.lineTo(p.x/1e6,p.y/1e6);
    ctx.fillStyle=copper(zone.net);
    ctx.fill("evenodd");
  }
  ctx.lineCap = "round";
  for (const trace of scene.traces) {
    if (trace.layer!==layer) continue;
    ctx.beginPath();
    ctx.moveTo(trace.start.x/1e6,trace.start.y/1e6);
    if (trace.mid) ctx.lineTo(trace.mid.x/1e6,trace.mid.y/1e6);
    ctx.lineTo(trace.end.x/1e6,trace.end.y/1e6);
    ctx.lineWidth=trace.width/1e6;
    ctx.strokeStyle=copper(trace.net);
    ctx.stroke();
  }
  for (const pad of scene.pads) if (pad.side===side) {
    const [,y,,h]=pad.size;
    const gold=ctx.createLinearGradient(0,y-h/2,0,y+h/2);
    gold.addColorStop(0,"#ffe6a6");
    gold.addColorStop(1,"#dba449");
    ctx.fillStyle=pad.open && !(net && pad.net===net)?gold:copper(pad.net);
    ctx.fill(aperture(pad.size,pad.shape));
  }
  for (const line of scene.silk) if (line.side===side) {
    ctx.beginPath();
    ctx.moveTo(...line.start);
    ctx.lineTo(...line.end);
    ctx.strokeStyle="#f3faef";
    ctx.lineWidth=line.width;
    ctx.stroke();
  }
  for (const art of scene.silkPolygons) if (art.side===side) {
    ctx.beginPath();
    for (const [i,p] of art.points.entries()) {
      if (!i) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
    ctx.closePath();
    ctx.fillStyle=ctx.strokeStyle="#f3faef";
    if (art.solid) ctx.fill("evenodd");
    if (art.width) { ctx.lineWidth=art.width; ctx.stroke(); }
  }
  for (const hole of scene.holes) {
    const path=aperture(hole);
    ctx.save();
    ctx.clip(path);
    ctx.fillStyle="#785935";
    ctx.fill(path);
    // Restrict the through opening to the overlap of the two projected rims.
    ctx.globalCompositeOperation="destination-out";
    ctx.translate(...rim);
    ctx.fill(path);
    ctx.restore();
  }
}
