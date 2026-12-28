import { generateBoard } from "../board-generator/index.ts";
import { jsonHash, reviewedSource, sha, type Recipe } from "./reviewed.ts";
import { request } from "../contracts/index.ts";
import { route } from "../router/index.ts";

export type { Recipe } from "./reviewed.ts";
export async function prepare(name: Recipe, signal?: AbortSignal) {
  const { source: { circuit, ticket, layout }, pin } = reviewedSource(name);
  const baseline = { ...layout, vias: [], segments: name === "parallel" ? [] :
    layout.segments.filter(s => ["feed", "east", "drain"].includes(s.id)) };
  const built = await generateBoard(ticket, circuit, baseline);
  if (!built.ok) throw Error(built.diagnostics[0].message);
  const { receipt, pcb } = built.snapshot.data;
  const prior = { circuit, layout: baseline, receipt, pcb: new TextEncoder().encode(pcb.text) };
  const result = await route(request(ticket.project, 1, 1), prior, {
    ...(signal && { signal }),
    ...(name === "divider" && { stroke: {
      from: "R1.2", to: "TP3.1", bends: [{ at: ["125", "71"], via: true }, { at: ["125", "81"], via: true }],
    } }),
  });
  const { candidate, provenance, incomplete } = result;
  const inputs = [...candidate.compilation.files, candidate.pcb].map(f => [f.name, sha(f.text)]);
  if (jsonHash(inputs) !== pin.inputs || jsonHash({ provenance, incomplete, layout: candidate.layout }) !== pin.route)
    throw Error("Unreviewed generated project or route");
  return result;
}
