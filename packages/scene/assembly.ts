import type { Transform } from "../project/assembly.ts";
import type { XYZ } from "./index.ts";

// Input vertices (including already turned-over rear bodies) are in board mm.
// Only the two project datums still carry nanometres.
export function placement({origin,rotation,translation}:Transform) {
  const o=origin.map(n=>n/1e6), t=translation.map(n=>n/1e6);
  return ([x,y,z]:XYZ):XYZ=>{
    x-=o[0]!; y-=o[1]!; z-=o[2]!;
    const axis=(i:number)=>{
      const r=rotation[i]!;
      return t[i]!+r[0]!*x+r[1]!*y+r[2]!*z;
    };
    return [axis(0),axis(1),axis(2)];
  };
}

export function frame(vertices:XYZ[]) {
  const low=[Infinity,Infinity,Infinity], high=[-Infinity,-Infinity,-Infinity];
  for (const vertex of vertices) vertex.forEach((v,i)=>{
    low[i]=Math.min(low[i]!,v);
    high[i]=Math.max(high[i]!,v);
  });
  const span=Math.hypot(...high.map((n,i)=>n-low[i]!));
  if (!Number.isFinite(span) || span<=0) throw Error("Invalid preview extent");
  return {centre:low.map((n,i)=>(n+high[i]!)/2) as XYZ,span};
}

type Camera={yaw:number;tilt:number;zoom:number;x:number;y:number};
export function projection({centre,span}:ReturnType<typeof frame>,camera:Camera,width:number,height:number,ratio:number) {
  const yaw=camera.yaw*Math.PI/180, tilt=camera.tilt*Math.PI/180;
  const a=Math.cos(yaw), b=Math.sin(yaw), c=Math.cos(tilt), s=Math.sin(tilt);
  const scale=camera.zoom*Math.min(.85*width,.92*height)/span;
  const project=([x,y,z]:XYZ):XYZ=>{
    x-=centre[0]; y-=centre[1]; z-=centre[2];
    const v=b*x+a*y;
    return [width/2+ratio*camera.x+scale*(a*x-b*y),
      height/2+ratio*camera.y+scale*(c*v-s*z),s*v+c*z];
  };
  return {project,scale};
}

// All stock and box faces are parallelograms. Interpolate camera depth at
// pixel centres, not face centroids. Two tilted faces can exchange order
// inside their overlap. The winning fragment owns the pointer hit as well.
export function depthBuffer<T>(width:number,height:number) {
  const depth=new Float64Array(width*height).fill(-Infinity);
  const owner=new Uint32Array(width*height);
  const hits:T[]=[];
  function face(p:XYZ,u:XYZ,v:XYZ,hit:T,draw:(index:number)=>boolean) {
    const [x,y,z]=p;
    const dx=u[0]-x, dy=u[1]-y, ex=v[0]-x, ey=v[1]-y;
    const det=dx*ey-dy*ex;
    if (Math.abs(det)<1e-8) return;
    const left=Math.max(0,Math.floor(x+Math.min(0,dx)+Math.min(0,ex)));
    const right=Math.min(width,Math.ceil(x+Math.max(0,dx)+Math.max(0,ex)));
    const top=Math.max(0,Math.floor(y+Math.min(0,dy)+Math.min(0,ey)));
    const bottom=Math.min(height,Math.ceil(y+Math.max(0,dy)+Math.max(0,ey)));
    const id=hits.push(hit);
    for (let j=top;j<bottom;j++) for (let i=left;i<right;i++) {
      const a=((i+.5-x)*ey-(j+.5-y)*ex)/det;
      const b=((j+.5-y)*dx-(i+.5-x)*dy)/det;
      if (a<0 || b<0 || a>1 || b>1) continue;
      const d=z+(u[2]-z)*a+(v[2]-z)*b, k=j*width+i;
      if (d>=depth[k]! && draw(k)) {depth[k]=d;owner[k]=id;}
    }
  }
  function pick(x:number,y:number) {
    if (x>=0 && y>=0 && x<width && y<height) return hits[owner[Math.floor(y)*width+Math.floor(x)]!-1];
  }
  return {face,pick};
}
