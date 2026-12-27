// Node-only synthetic recipes. Board coordinates are independent of sheet layout.
import { readFileSync } from "node:fs";
import { projectId, request } from "../contracts/index.ts";
import type { Layout } from "./index.ts";

export function example(name: "divider" | "parallel") {
  const circuit = readFileSync(new URL("../circuit/fixtures/" + name + ".json", import.meta.url));
  const ticket = request(projectId(name), 1, 0);
  const layout = structuredClone(name === "divider" ? divider : parallel);
  return { circuit, ticket, layout };
}

const divider: Layout = {
  version: 1,
  outline: { start: ["100", "60"], end: ["146", "96"] },
  stackup: { layers: ["F.Cu", "B.Cu"], thickness: "1.6" },
  placements: [
    { component: "input", at: ["107", "71"], clockwise: 0 },
    { component: "upper", at: ["117", "71"], clockwise: 0 },
    { component: "lower", at: ["133", "71"], clockwise: 0 },
    { component: "return", at: ["141", "71"], clockwise: 0 },
    { component: "tap", at: ["125", "87"], clockwise: 0 },
  ],
  segments: [
    { id: "feed", net: "supply", layer: "F.Cu", start: ["107", "71"], end: ["115.5", "71"], width: "0.32" },
    { id: "west", net: "middle", layer: "F.Cu", start: ["118.5", "71"], end: ["125", "71"], width: "0.32" },
    { id: "east", net: "middle", layer: "F.Cu", start: ["125", "71"], end: ["131.5", "71"], width: "0.32" },
    { id: "bridge", net: "middle", layer: "B.Cu", start: ["125", "71"], end: ["125", "81"], width: "0.32" },
    { id: "stub", net: "middle", layer: "F.Cu", start: ["125", "81"], end: ["125", "87"], width: "0.32" },
    { id: "drain", net: "ground", layer: "F.Cu", start: ["134.5", "71"], end: ["141", "71"], width: "0.32" },
  ],
  vias: [
    { id: "down", net: "middle", at: ["125", "71"], diameter: "1", drill: "0.5" },
    { id: "up", net: "middle", at: ["125", "81"], diameter: "1", drill: "0.5" },
  ],
};

const parallel: Layout = {
  version: 1,
  outline: { start: ["70", "75"], end: ["92", "105"] },
  stackup: { layers: ["F.Cu", "B.Cu"], thickness: "1.2" },
  placements: [
    { component: "bleed", at: ["81", "82"], clockwise: 0 },
    { component: "shunt", at: ["81", "97"], clockwise: 180 },
  ],
  segments: [
    { id: "signal", net: "high", layer: "F.Cu", start: ["82", "82"], end: ["82", "97"], width: "0.28" },
    { id: "return", net: "low", layer: "F.Cu", start: ["80", "82"], end: ["80", "97"], width: "0.28" },
  ],
  vias: [],
};
