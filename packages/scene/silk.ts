import { mmToNm } from "../contracts/index.ts";
import { children, need, one, optional, value, type Form } from "../kicad/sexpr.ts";

type XY = [number,number];
export type Mark = {layer:string; points:XY[]; width:number; solid:boolean};

// Board-level silk only. An unsupported polygon never becomes a filled
// approximation, and consuming silk must not clear copper or mask warnings.
export function silkMarks(root: Form) {
  const marks: Mark[] = [];
  const omitted = new Set<string>();
  const omittedLines = new Set<string>();
  let budget = 50000;
  for (const node of children(root)) {
    if (node.tag !== "gr_line" && node.tag !== "gr_poly") continue;
    const layer = optional(node,"layer");
    if (layer !== "F.SilkS" && layer !== "B.SilkS") continue;
    const line = node.tag === "gr_line";
    try {
      const point = (n:Form):XY => {
        if (--budget < 0 || n.items.length !== 2) throw Error();
        return [mmToNm(value(n)),mmToNm(value(n,1))];
      };
      const stroke = one(node,"stroke") ?? node;
      const raw = one(stroke,"width");
      const width = raw ? mmToNm(value(raw)) : 0;
      const solid = !line && optional(node,"fill") === "solid";
      if ((raw && raw.items.length !== 1) || width < 0 || (!solid && !width)) throw Error();
      if (!["solid","default"].includes(optional(stroke,"type") ?? "default")) {
        (line ? omittedLines : omitted).add(layer);
        continue;
      }
      if (!line && !["solid","none"].includes(optional(node,"fill") ?? "none")) throw Error();
      const points = line ? [point(need(node,"start")),point(need(node,"end"))] :
        children(need(node,"pts")).map(p => {
          if (p.tag !== "xy") throw Error();
          return point(p);
        });
      if (!line && points.length < 3) throw Error();
      marks.push({layer,points,width,solid});
    } catch {
      if (line) throw Error("Invalid silk line · check endpoints and positive stroke width");
      omitted.add(layer);
    }
  }
  return {marks,omitted,omittedLines};
}
