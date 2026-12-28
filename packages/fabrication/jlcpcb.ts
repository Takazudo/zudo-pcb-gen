import { mmToNm, nm, nmToMm } from "../contracts/index.ts";
import type { Board } from "../kicad/index.ts";
import { obstacles, resolveRules } from "../router/rules.ts";

// A dated subset, scoped to a single rectangular 2-layer 1 oz FR4 board,
// routed outline, green mask, lead-free HASL. All dimensions below in nm.
const pcb = "https://jlcpcb.com/capabilities/Capabilities";
const assembly = "https://jlcpcb.com/capabilities/pcb-assembly-capabilities";
export const profiles = {
  bare: {
    version: "2026-12-28.1", sources: [pcb], minSide: 3_000_000, maxSides: [670_000_000, 600_000_000],
    thickness: [800_000, 1_000_000, 1_200_000, 1_600_000, 2_000_000],
    track: 100_000, spacing: 100_000, smdSpace: 150_000, pad: 250_000, edge: 200_000,
    drill: 150_000, via: 250_000, viaDifference: 100_000, holeSpace: 200_000,
    maxDrillExclusive: 6_300_000,
  },
  economic: {
    version: "2026-12-28.1", sources: [pcb, assembly,
      "https://jlcpcb.com/help/article/bill-of-materials-for-pcb-assembly",
      "https://jlcpcb.com/help/article/pick-place-file-for-pcb-assembly",
      "https://jlcpcb.com/help/article/advice-for-bom-and-cpl-files-preparation"],
    minSide: 10_000_000, maxSides: [500_000_000, 470_000_000],
    thickness: [800_000, 1_000_000, 1_200_000, 1_600_000], side: "Top", quantity: 5,
  },
} as const;
for (const profile of Object.values(profiles)) {
  Object.freeze(profile.sources);
  Object.freeze(profile.maxSides);
  Object.freeze(profile.thickness);
  Object.freeze(profile);
}
Object.freeze(profiles);
export type Mode = keyof typeof profiles;

export function preflight(board: Board, mode: Mode) {
  if (mode !== "bare" && mode !== "economic") throw Error("Unknown profile");
  const bare = profiles.bare;
  const profile = mode === "bare" ? bare : { ...profiles.economic, fabrication: bare };
  const findings = new Set<string>();
  const [start, end] = board.outlines[0]!.points;
  const w = end!.x - start!.x, h = end!.y - start!.y;
  if (Math.min(w, h) < profile.minSide || Math.max(w, h) > profile.maxSides[0] ||
      Math.min(w, h) > profile.maxSides[1]) findings.add("board dimensions");
  if (!profile.thickness.some(t => t === board.thickness)) findings.add("thickness");
  if (board.footprints.some(f => f.pads.some(p => Math.min(p.width, p.height) < bare.pad)))
    findings.add("minimum pad");
  if (board.vias.some(v => !v.drill || v.diameter < bare.via || v.drill.width < bare.drill ||
      v.drill.width >= bare.maxDrillExclusive || v.diameter - v.drill.width < bare.viaDifference))
    findings.add("via dimensions");
  // Conservatively use the largest relevant clearance for all different
  // nets and all via pairs, including the annulus in the spacing check.
  const mm = (n: number) => nmToMm(nm(n));
  try {
    obstacles(board, resolveRules({ width: mm(bare.track), minimumWidth: mm(bare.track),
      clearance: mm(Math.max(bare.spacing, bare.holeSpace, bare.smdSpace)),
      edge: mm(bare.edge), via: mm(bare.via), drill: mm(bare.drill),
      minimumDrill: mm(bare.drill), minimumRing: mm(bare.viaDifference / 2) }));
  } catch (error) {
    findings.add(error instanceof Error ? error.message : "unsupported geometry");
  }
  const unresolved = ["confirm material, copper, mask, finish and current vendor options",
    "review same-net spacing, ink, mask webs and fabrication tolerances"];
  if (mode === "economic") unresolved.push("review real packages, sourcing, rotation, fiducials and assembly clearances");
  return { mode, profile, findings: [...findings], unresolved, approved: false as const };
}

// The reviewed generated chip footprints are centred on their placement
// anchors. A test pad is copper only and must not become a purchased part.
export function assemblyFiles(board: Board) {
  const refs = new Set<string>();
  const bom = ["Comment,Designator,Footprint"];
  const cpl = ["Designator,Mid X,Mid Y,Layer,Rotation"];
  const excluded: string[] = [];
  for (const fp of board.footprints) {
    const ref = fp.ref?.toUpperCase();
    if (!ref || !/^[A-Z]+[0-9]+$/.test(ref) || refs.has(ref)) throw Error("Invalid or duplicate designator");
    refs.add(ref);
    if (fp.library === "ZudoSynthetic:TestPad") { excluded.push(ref); continue; }
    if (!/^ZudoSynthetic:(C_Narrow|R_Narrow|R_Wide)$/.test(fp.library) || fp.layer !== "F.Cu" ||
        fp.angle % 90_000_000 || !fp.value || !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(fp.value))
      throw Error("Unsupported assembly component");
    bom.push([fp.value, ref, fp.library.split(":")[1]].join(","));
    cpl.push([ref, nmToMm(fp.anchor.x), nmToMm(nm(-fp.anchor.y)), "Top", (360 - fp.angle / 1e6) % 360].join(","));
  }
  if (bom.length === 1) throw Error("No populated parts");
  return { bom: bom.join("\r\n") + "\r\n", cpl: cpl.join("\r\n") + "\r\n", excluded };
}

// Read the independent native front-side placement export, including bare
// test pads. Restrict the CSV dialect to the reviewed ASCII catalog.
export function comparePositions(board: Board, bytes: Uint8Array, files: ReturnType<typeof assemblyFiles>) {
  const canonical = assemblyFiles(board);
  if (files.bom !== canonical.bom || files.cpl !== canonical.cpl ||
      JSON.stringify(files.excluded) !== JSON.stringify(canonical.excluded))
    throw Error("Assembly header, order or content mismatch");
  const lines = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    .replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.shift() !== "Ref,Val,Package,PosX,PosY,Rot,Side" || lines.length !== board.footprints.length)
    throw Error("Incomplete position export");
  // Native rows may arrive in a different order. Bind every row by its
  // unique reference, including the positions of omitted copper-only pads.
  const pending = new Map(board.footprints.map(fp => [fp.ref, fp]));
  const bom = ["Comment,Designator,Footprint"], cpl = ["Designator,Mid X,Mid Y,Layer,Rotation"];
  const rows = new Map<string, { value: string; part: string; x: string; y: string; rotation: number }>();
  for (const line of lines) {
    const match = /^"([A-Z]+\d+)","([\w.+-]+)","(\w+)",(-?\d+\.\d+),(-?\d+\.\d+),(-?\d+\.\d+),top$/.exec(line);
    if (!match) throw Error("Unsupported position row");
    const [, ref, value, part, rawX, rawY, angle] = match;
    const fp = pending.get(ref);
    const x = mmToNm(rawX!), y = mmToNm(rawY!), rotation = mmToNm(angle!);
    if (!fp || !pending.delete(ref) || fp.value !== value || fp.library !== "ZudoSynthetic:" + part ||
        x !== fp.anchor.x || y !== -fp.anchor.y || rotation !== (360_000_000 - fp.angle) % 360_000_000)
      throw Error("Native placement mismatch");
    if (part !== "TestPad") rows.set(ref!, { value: value!, part: part!, x: nmToMm(x), y: nmToMm(y), rotation: rotation / 1e6 });
  }
  for (const { ref } of board.footprints) {
    const row = rows.get(ref!);
    if (!row) continue;
    bom.push([row.value, ref, row.part].join(","));
    cpl.push([ref, row.x, row.y, "Top", row.rotation].join(","));
  }
  if (pending.size || files.bom !== bom.join("\r\n") + "\r\n" || files.cpl !== cpl.join("\r\n") + "\r\n")
    throw Error("Native placement mismatch");
}
