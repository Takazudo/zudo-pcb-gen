import type { View as ProjectView } from "../project/view.ts";
import { depthBuffer, frame, placement, projection } from "../scene/assembly.ts";
import type { XYZ } from "../scene/index.ts";
import { aperture, paintLayer, type Camera } from "../../apps/viewer/src/features/scene/render.ts";
import type { Board, Probe } from "./probe.ts";
import { localScene, markers } from "./render.ts";

function design(data:ProjectView,board:Board) {
  const surface=localScene(data,board);
  const outline=new Path2D();
  for (const [x,y] of surface.outline) outline.lineTo(x,y);
  outline.closePath();
  const stock=[0,surface.thickness].flatMap(z=>surface.outline.map(([x,y]):XYZ=>[x,y,z]));
  const contacts=board.copper.map(c=>{
    if (c.kind==="track") {
      const path=new Path2D();
      path.moveTo(c.start[0]/1e6,c.start[1]/1e6);
      path.lineTo(c.end[0]/1e6,c.end[1]/1e6);
      return {path,id:c.id,layer:c.layer,width:c.width/1e6};
    }
    const x=c.at[0]/1e6, y=c.at[1]/1e6;
    if (c.kind==="via") {
      const size:[number,number,number,number,number]=[x,y,c.diameter/1e6,c.diameter/1e6,0];
      for (const side of [1,-1] as const)
        surface.pads.push({net:c.net,open:false,side,shape:"circle",size});
      return {path:aperture(size),id:c.id,layer:"*.Cu",width:0};
    }
    return {id:c.id,layer:"F.Cu",width:0,
      path:aperture([x,y,c.width/1e6,c.height/1e6,c.angle/1e6],c.shape)};
  }).reverse();
  return {surface,stock,board,outline,contacts};
}

export function assembly(data:ProjectView) {
  const designs=new Map<string,ReturnType<typeof design>>();
  const notes:string[]=[];
  const placed=(data.assembly?.instances ?? []).flatMap(({id,design:key,transform})=>{
    if (!transform) {notes.push(id+" unplaced · omitted");return [];}
    try {
      let local=designs.get(key);
      if (!local) {
        local=design(data,data.boards.find(b=>b.id===key)!);
        designs.set(key,local);
        if (local.surface.models.some(m=>m.fallback)) notes.push(key+" · Amber placeholders");
      }
      const world=placement(transform);
      const stock=local.stock.map(world);
      const bodies=local.surface.models.map((m,i)=>({
        part:local.board.models[i]!.part,fallback:m.fallback,vertices:m.vertices.map(world),
      }));
      const vertices=stock.concat(bodies.flatMap(m=>m.vertices));
      frame(vertices);
      return [{scope:"instance:"+id,id,local,stock,bodies,vertices}];
    } catch {
      notes.push(id+" · Invalid preview omitted");
      return [];
    }
  });
  return {placed,notes};
}

type Occurrence=ReturnType<typeof assembly>["placed"][number];
type Hit={scope:string;object:(x:number,y:number)=>string};
const walls=[[0,1,4],[1,2,5],[2,3,6],[3,0,7]] as const;
const box=[[0,1,3],[4,5,7],...walls] as const;

export function drawAssembly(ctx:CanvasRenderingContext2D,visible:Occurrence[],camera:Camera,scope:string,selected:Probe) {
  const {canvas}=ctx;
  // Limit temporary depth, selection and RGBA buffers on large HiDPI displays.
  const ratio=Math.min(devicePixelRatio,2,Math.sqrt(2_000_000/(canvas.clientWidth*canvas.clientHeight)));
  const width=canvas.width=Math.round(canvas.clientWidth*ratio);
  const height=canvas.height=Math.round(canvas.clientHeight*ratio);
  if (!width || !height || !visible.length) return;
  const extent=frame(visible.flatMap(o=>o.vertices));
  const {project,scale}=projection(extent,camera,width,height,ratio);
  const buffer=depthBuffer<Hit>(width,height);
  const output=ctx.createImageData(width,height);
  const pixels=new Uint32Array(output.data.buffer);
  // Use the browser's own ImageData channel order for solid fragments.
  function solid(rgb:number) {
    const color=new Uint32Array(new Uint8Array([rgb>>16,rgb>>8,rgb,255]).buffer)[0]!;
    return (i:number)=>{pixels[i]=color;return true;};
  }
  for (const occurrence of visible) {
    const {local,stock,bodies,scope:key}=occurrence;
    const {surface,outline,board,contacts}=local;
    const focused=scope===key;
    const points=stock.map(project);
    const boardHit={scope:key,object:()=>""};
    for (const [i,j,k] of walls)
      buffer.face(points[i]!,points[j]!,points[k]!,boardHit,solid(focused?0x53b79f:0x967b4b));

    // Project both rims. The signed projected area determines the local
    // visible side even for upright and inverted occurrences.
    const [x,y,u,v]=surface.bounds;
    const origin=points[0]!, across=points[1]!, down=points[3]!;
    const a=(across[0]-origin[0])/(u-x), b=(across[1]-origin[1])/(u-x);
    const c=(down[0]-origin[0])/(v-y), d=(down[1]-origin[1])/(v-y);
    const det=a*d-b*c;
    if (Math.abs(det)>1e-10*scale*scale) {
      const side=det>0?1:-1, offset=side===1?4:0;
      const p=points[offset]!, q=points[4-offset]!;
      const matrix=new DOMMatrix([a,b,c,d,p[0],p[1]]).translate(-x,-y);
      const inverse=matrix.inverse();
      const far=inverse.transformPoint({x:q[0],y:q[1]});
      const layer=side===1?"F.Cu":"B.Cu";
      // Rasterize only the visible artwork in screen space. The common
      // depth buffer decides which pixels survive, including drill openings.
      ctx.clearRect(0,0,width,height);
      ctx.save();
      ctx.setTransform(matrix);
      paintLayer(ctx,surface,outline,side,true,focused?selected.net?.id:undefined,[far.x-x,far.y-y]);
      if (focused) {
        ctx.strokeStyle="#77e2c4";
        ctx.lineWidth=5*ratio/scale;
        ctx.stroke(outline);
        ctx.resetTransform();
        for (const {centre,layers} of markers(board,selected)) {
          if (!layers.includes(layer) && !layers.includes("*.Cu")) continue;
          const at=matrix.transformPoint({x:centre.x/1e6,y:centre.y/1e6});
          ctx.beginPath();
          ctx.arc(at.x,at.y,9*ratio,0,Math.PI*2);
          ctx.lineWidth=2*ratio;
          ctx.stroke();
        }
      }
      ctx.restore();
      const corners=points.slice(offset,offset+4);
      const left=Math.max(0,Math.floor(Math.min(...corners.map(p=>p[0]))));
      const top=Math.max(0,Math.floor(Math.min(...corners.map(p=>p[1]))));
      const w=Math.min(width,Math.ceil(Math.max(...corners.map(p=>p[0]))))-left;
      const h=Math.min(height,Math.ceil(Math.max(...corners.map(p=>p[1]))))-top;
      const artwork=w>0 && h>0 ? new Uint32Array(ctx.getImageData(left,top,w,h).data.buffer) : undefined;
      const object=(x:number,y:number)=>{
        const p=inverse.transformPoint({x,y});
        ctx.lineCap="round";
        for (const contact of contacts) {
          if (contact.layer!==layer && contact.layer!=="*.Cu") continue;
          if (contact.width) ctx.lineWidth=contact.width;
          if (contact.width ? ctx.isPointInStroke(contact.path,p.x,p.y) :
            ctx.isPointInPath(contact.path,p.x,p.y)) return contact.id;
        }
        return "";
      };
      if (artwork) buffer.face(p,points[offset+1]!,points[offset+3]!,{scope:key,object},i=>{
        const pixel=artwork[(Math.floor(i/width)-top)*w+(i%width-left)];
        if (!pixel) return false;
        pixels[i]=pixel;
        return true;
      });
    }
    for (const {vertices,part,fallback} of bodies) {
      const corners=vertices.map(project);
      const colors=focused && selected.part?.id===part ? [0xffe477,0xeeb544,0xd69327] :
        fallback ? [0xf5bf6d,0xac733d,0x885328] : [0x708195,0x435568,0x324151];
      box.forEach(([i,j,k],n)=>buffer.face(corners[i]!,corners[j]!,corners[k]!,
        {scope:key,object:()=>part},solid(colors[n<2?0:1+n%2]!)));
    }
  }
  ctx.putImageData(output,0,0);
  return (clientX:number,clientY:number)=>{
    const rect=canvas.getBoundingClientRect();
    // MouseEvent reports integral CSS pixels. Sample their centres before
    // scaling into a backing store rounded to whole device pixels.
    const x=(clientX+.5-rect.left)*width/rect.width;
    const y=(clientY+.5-rect.top)*height/rect.height;
    const hit=buffer.pick(x,y);
    if (hit) return {scope:hit.scope,id:hit.object(Math.floor(x)+.5,Math.floor(y)+.5)};
  };
}
