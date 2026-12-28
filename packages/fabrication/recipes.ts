import { generateBoard } from "../board-generator/index.ts";
import { example } from "../board-generator/examples.ts";
import { request } from "../contracts/index.ts";
import { route } from "../router/index.ts";

export type Recipe = "divider" | "parallel";
export async function prepare(name: Recipe, signal?: AbortSignal) {
  if (name !== "divider" && name !== "parallel") throw Error("Expected a reviewed fixture");
  const { circuit, ticket, layout } = example(name);
  const baseline = { ...layout, vias: [], segments: name === "parallel" ? [] :
    layout.segments.filter(s => ["feed", "east", "drain"].includes(s.id)) };
  const built = await generateBoard(ticket, circuit, baseline);
  if (!built.ok) throw Error(built.diagnostics[0].message);
  const { receipt, pcb } = built.snapshot.data;
  const prior = { circuit, layout: baseline, receipt, pcb: new TextEncoder().encode(pcb.text) };
  return route(request(ticket.project, 1, 1), prior, {
    ...(signal && { signal }),
    ...(name === "divider" && { stroke: {
      from: "R1.2", to: "TP3.1", bends: [{ at: ["125", "71"], via: true }, { at: ["125", "81"], via: true }],
    } }),
  });
}
