import type { Scene, XYZ } from "../../../../../packages/scene/index.ts";

export const home = () => ({yaw:-9, tilt:28, zoom:1, x:0, y:0});
export type Camera = ReturnType<typeof home>;
type Shape = [number,number,number,number,number];
const radians = (n:number)=>n*Math.PI/180;

function aperture([x,y,w,h,angle]:Shape,shape="oval") {
  const path = new Path2D();
  const radius = shape==="rect"?0:shape==="roundrect"?Math.min(w,h)/5:Math.min(w,h)/2;
  path.roundRect(-w/2,-h/2,w,h,radius);
  const result = new Path2D();
  result.addPath(path,new DOMMatrix().translate(x,y).rotate(angle));
  return result;
}

export function paint(ctx:CanvasRenderingContext2D, scene:Scene, camera:Camera, parts:boolean, mask:boolean, net?:string) {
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
      const palette = model.fallback ? ["#f5bf6d","#ac733d","#885328"] : ["#708195","#435568","#324151"];
      return [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]].map((indices,i)=>{
        const points = indices.map(j=>corners[j]!);
        return {points,depth:points.reduce((sum,p)=>sum+p[2],0),color:palette[i<2?0:1+i%2]!};
      });
    });
    for (const f of faces.sort((a,b)=>a.depth-b.depth)) face(f.points,f.color);
  }
  components(-side);
  const outline = new Path2D();
  scene.outline.forEach(([x,y],i)=>{
    outline.lineTo(x,y);
    const [u,v] = scene.outline.at(i-1)!;
    const wall = [project([u,v,0]),project([x,y,0]),project([x,y,thickness]),project([u,v,thickness])];
    face(wall,"#967b4b");
  });
  outline.closePath();
  ctx.save();
  const [ox,oy] = project([0,0,z]);
  ctx.transform(a,b*c,-b,a*c,ox,oy);
  ctx.clip(outline);
  const finish=ctx.createLinearGradient(x0,y0,x1,y1);
  finish.addColorStop(0,mask?"#266a5e":"#94794c");
  finish.addColorStop(1,mask?"#10463f":"#665035");
  ctx.fillStyle = finish;
  ctx.fill(outline);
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
  for (const hole of scene.holes) {
    const path=aperture(hole);
    ctx.save();
    ctx.clip(path);
    ctx.fillStyle="#785935";
    ctx.fill(path);
    // Restrict the through opening to the overlap of the two projected rims.
    ctx.globalCompositeOperation="destination-out";
    ctx.translate(b*s*side*thickness/c,a*s*side*thickness/c);
    ctx.fill(path);
    ctx.restore();
  }
  ctx.restore();
  components(side);
}
