// Node only. Reuse the inventoried synthetic author circuit and generator
// recipe. No project file discovery, host path or model lookup in the reader.
import { example } from "../board-generator/examples.ts";
import { encode } from "./check.ts";

export function divider() {
  const { circuit, layout } = example("divider");
  const manifest = { version: 1, product: "divider", circuits: [{ id: "divider", file: "circuits/divider.json" }],
    blocks: [{ id: "stage", circuit: "divider", board: "front" }], sheets: [],
    boards: [{ id: "front", file: "boards/front/board.json" }] };
  const resources = new Map<string,Uint8Array>([["circuits/divider.json", circuit], ["boards/front/board.json", encode(layout)]]);
  return { manifestBytes: encode(manifest), resources };
}

export function twoBoard() {
  const { resources } = divider();
  const ports = [{ id: "out", component: "tap", pin: "tip", net: "middle" },
    { id: "return", component: "return", pin: "tip", net: "ground" }];
  const designs = ["front","core"];
  const manifest = { version: 1, product: "stack", circuits: [{ id: "divider", file: "circuits/divider.json" }],
    blocks: designs.map(id => ({ id, circuit: "divider", board: id, ports })),
    boards: designs.map(id => ({ id, file: "boards/" + id + "/board.json" })),
    sheets: [{ id: "controls", parts: ["front:upper","core:upper","front:tap","core:tap"] }],
    links: ports.map(({ id }) => ({ id, from: "front:" + id, to: "core:" + id })), assembly: "assembly.json" };
  const origin = ["123","78","0"];
  resources.set("boards/core/board.json", encode(example("divider").layout));
  resources.set("assembly.json", encode({ version: 1, instances: [
    { id: "base", design: "core", transform: { origin, translation: ["0","0","0"] } },
    { id: "panel", design: "front", transform: { origin, translation: ["0","0","13.6"],
      rotation: [[0,-1,0],[1,0,0],[0,0,1]] } }],
    pairs: ports.map(({ id }) => ({ from: "panel:front:" + id, to: "base:core:" + id })) }));
  return { manifestBytes: encode(manifest), resources };
}
