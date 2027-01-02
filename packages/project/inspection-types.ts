import type { Origin, Revision } from "../contracts/index.ts";
import type { Assembly } from "./assembly.ts";

// Board space, integer nm and clockwise microdegrees. All object IDs
// include the board scope. Empty net and pin strings mean no assignment.
export type XY = [number, number];
export type Drill = { width: number; height: number; offset: XY | null } | null;
export type Land = {
  id: string; number: string; net: string; type: string; shape: string; layers: string[];
  at: XY; angle: number; width: number; height: number; drill: Drill; ratio: string | null;
};
export type Footprint = {
  id: string; ref: string; value: string; layer: string; at: XY; angle: number;
  mechanical: boolean; placeholder: boolean; pads: Land[];
};
export type InspectionBoard = {
  id: string; thickness: number | null; warnings: string[];
  correspondence: "board-only" | "terminal-match";
  nets: { id: string; name: string }[];
  footprints: Footprint[];
  parts: { id: string; footprint: string; pins: {
    id: string; number: string; occurrences: string[]; net: string; pads: string[];
  }[] }[];
  traces: { id: string; net: string; layer: string; start: XY; mid: XY | null; end: XY; width: number }[];
  vias: { id: string; net: string; at: XY; layers: string[]; diameter: number; drill: Drill; type: string }[];
  zones: { id: string; net: string; layers: string[]; keepout: boolean; outlines: XY[][];
    fills: { layer: string; points: XY[] }[] }[];
  silk: import("../scene/silk.ts").Mark[];
  outlines: { id: string; kind: string; points: XY[] }[];
};
export type InspectionView = {
  version: 3; revision: Revision; origins: Origin[]; boards: InspectionBoard[];
  assembly: Assembly | null; hash: string;
};
