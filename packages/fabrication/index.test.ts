import assert from "node:assert/strict";
import test from "node:test";
import { example } from "../board-generator/examples.ts";
import { authorize } from "./reviewed.ts";
import { cliBuild, checkNetlistTool, profileDigest } from "./evidence.ts";
import { nm } from "../contracts/index.ts";
import { assemblyFiles, comparePositions, preflight } from "./jlcpcb.ts";
import { prepare } from "./recipes.ts";
import { prepareReplay } from "./replay.ts";
import { readCam } from "./cam.ts";
import { sha, verify, type Context } from "./package.ts";

test("authorization binds exact fixture bytes and placement, even for the same project name", () => {
  for (const name of ["divider", "parallel"] as const) {
    const source = example(name);
    authorize(name, source);
    const circuit = Buffer.concat([source.circuit, Buffer.from("\n")]);
    assert.throws(() => authorize(name, { ...source, circuit }), /Unreviewed/);
    assert.throws(() => authorize(name, { ...source, layout: { ...source.layout, segments: [] } }), /Unreviewed/);
  }
});

test("CSV headers, column order and paired board order are mandatory", async () => {
  const { board } = (await prepare("parallel")).candidate;
  const files = assemblyFiles(board);
  const positions = Buffer.from('Ref,Val,Package,PosX,PosY,Rot,Side\n"C4","100nF","C_Narrow",81.0,-97.0,180.0,top\n' +
    '"R8","47k","R_Narrow",81.0,-82.0,0.0,top\n');
  comparePositions(board, positions, files);
  for (const key of ["bom", "cpl"] as const) {
    const [header, first, second] = files[key].split("\r\n") as [string, string, string];
    for (const invalid of [
      [header.split(",").reverse().join(","), first, second], ["", first, second],
      [header, second, first], [header, first, first],
    ]) assert.throws(() => comparePositions(board, positions, { ...files, [key]: invalid.join("\r\n") + "\r\n" }), /mismatch/);
  }
  for (const replacement of ["180.0000001", "540.0", "0.0"]) {
    const bad = Buffer.from(positions.toString().replace("180.0", replacement));
    assert.throws(() => comparePositions(board, bad, files), /mismatch|decimal/);
  }
});

test("assembly has one row per placed chip, explicit omissions and matching metric, CCW placement", async () => {
  const { board } = (await prepare("divider")).candidate;
  const files = assemblyFiles(board);
  assert.deepEqual(files.excluded, ["TP1", "TP2", "TP3"]);
  assert.equal(files.bom, "Comment,Designator,Footprint\r\n10k,R2,R_Wide\r\n10k,R1,R_Wide\r\n");
  assert.equal(files.cpl, "Designator,Mid X,Mid Y,Layer,Rotation\r\nR2,133,-71,Top,0\r\nR1,117,-71,Top,0\r\n");
  const rc = (await prepare("parallel")).candidate.board;
  assert.match(assemblyFiles(rc).cpl, /C4,81,-97,Top,180\r\n/);
  const pos = Buffer.from('Ref,Val,Package,PosX,PosY,Rot,Side\n"C4","100nF","C_Narrow",81.0,-97.0,180.0,top\n' +
    '"R8","47k","R_Narrow",81.0,-82.0,0.0,top\n');
  comparePositions(rc, pos, assemblyFiles(rc));
  assert.throws(() => comparePositions(rc, Buffer.from(pos.toString().replace("180.0", "0.0")), assemblyFiles(rc)), /mismatch/);
  rc.footprints[1]!.ref = "r8";
  assert.throws(() => assemblyFiles(rc), /designator/);
  rc.footprints[1]!.ref = "C4";
  rc.footprints[1]!.value = "=2+2";
  assert.throws(() => assemblyFiles(rc), /assembly/);
});

test("vendor profiles distinguish PCB from economic assembly and retain unresolved items", async () => {
  const { board } = (await prepare("divider")).candidate;
  const bare = preflight(board, "bare"), pcba = preflight(board, "economic");
  assert.notEqual(profileDigest("bare"), profileDigest("economic"));
  assert(Object.isFrozen(bare.profile) && Object.isFrozen(pcba.profile.thickness));
  assert("fabrication" in pcba.profile && pcba.profile.fabrication === bare.profile);
  assert.deepEqual(bare.findings, []);
  assert.deepEqual(pcba.findings, []);
  assert(pcba.unresolved.length > bare.unresolved.length && !pcba.approved && !bare.approved);
  board.thickness = nm(2_000_000);
  assert.deepEqual(preflight(board, "bare").findings, []);
  assert.deepEqual(preflight(board, "economic").findings, ["thickness"]);
  board.vias[0]!.drill!.width = nm(100_000);
  assert(preflight(board, "bare").findings.includes("via dimensions"));
  board.traces[0]!.width = nm(99_999);
  assert(preflight(board, "bare").findings.some(f => f.includes("narrow")));
});

// Hand-specified geometry and drill hits, independent of the program under test.
function oracle() {
  const files = new Map<string, Uint8Array>();
  const inventory: object[] = [];
  const add = (suffix: string, text: string) => files.set("divider" + suffix, Buffer.from(text));
  const apertures = ["%ADD10C,1.5*%", "%ADD11R,1X1.5*%", "%ADD12C,1*%", "%ADD13C,0.32*%"];
  const pads = [
    ["TP1", "1", "IN", 107, 71], ["TP2", "1", "GND", 141, 71], ["TP3", "1", "OUT", 125, 87],
    ["R1", "1", "IN", 115.5, 71], ["R1", "2", "OUT", 118.5, 71],
    ["R2", "1", "OUT", 131.5, 71], ["R2", "2", "GND", 134.5, 71],
  ] as const;
  const flashes = (mask: boolean) => pads.flatMap(([ref, pin, net, x, y]) => [
    ref.startsWith("R") ? "D11*" : "D10*",
    ...(mask ? ["%TO.C," + ref + "*%"] : ["%TO.P," + ref + "," + pin + "*%", "%TO.N,/" + net + "*%"]),
    "X" + x * 1e6 + "Y-" + y * 1e6 + "D03*", "%TD*%",
  ]);
  function plot(name: string, role: string, body: string[] = []) {
    const polarity = role.startsWith("Solder") ? "Negative" : "Positive";
    inventory.push({ Path: "divider-" + name, FileFunction: role, FilePolarity: polarity });
    add("-" + name, ["%TF.GenerationSoftware,KiCad,Pcbnew,10.0.9*%", "%TF.CreationDate,2026-12-28T00:00:00Z*%",
      "%TF.ProjectId,divider,64697669-6465-4722-9e6b-696361645f70,rev?*%", "%TF.SameCoordinates,Original*%",
      "%TF.FileFunction," + (role === "Profile" ? "Profile,NP" : role.replace("Mask", "mask")) + "*%",
      ...(role === "Profile" ? [] : ["%TF.FilePolarity," + polarity + "*%"]),
      "%FSLAX46Y46*%", "G04 Gerber Fmt 4.6, Leading zero omitted, Abs format (unit mm)*",
      "G04 Created by KiCad (PCBNEW 10.0.9) date 2026-12-28 00:00:00*", "%MOMM*%", "%LPD*%", "G01*", ...body, "M02*"].join("\n"));
  }
  const vias = ["D12*", "%TO.N,/OUT*%", "X125000000Y-71000000D03*", "X125000000Y-81000000D03*"];
  plot("F_Cu.gtl", "Copper,L1,Top", [...apertures, ...flashes(false), ...vias, "D13*",
    "X118500000Y-71000000D02*", "X125000000Y-71000000D01*", "X131500000Y-71000000D01*",
    "X125000000Y-81000000D02*", "X125000000Y-87000000D01*",
    "%TO.N,/IN*%", "X107000000Y-71000000D02*", "X115500000Y-71000000D01*",
    "%TO.N,/GND*%", "X134500000Y-71000000D02*", "X141000000Y-71000000D01*"]);
  plot("B_Cu.gbl", "Copper,L2,Bot", [...apertures, ...vias, "D13*", "X125000000Y-71000000D02*", "X125000000Y-81000000D01*"]);
  plot("F_Mask.gts", "SolderMask,Top", [...apertures, ...flashes(true)]);
  plot("B_Mask.gbs", "SolderMask,Bot");
  plot("F_Silkscreen.gto", "Legend,Top", ["%ADD10C,0.15*%", "D10*", "X0Y0D02*", "X1Y1D01*"]);
  plot("B_Silkscreen.gbo", "Legend,Bot");
  plot("Edge_Cuts.gm1", "Profile", ["%ADD10C,0.05*%", "D10*", "X100000000Y-60000000D02*",
    "X146000000Y-60000000D01*", "X146000000Y-96000000D01*", "X100000000Y-96000000D01*", "X100000000Y-60000000D01*"]);
  add("-job.gbrjob", JSON.stringify({ GeneralSpecs: { ProjectId: { Name: "divider", GUID: "64697669-6465-4722-9e6b-696361645f70", Revision: "rev?" }, BoardThickness: 1.6, LayerNumber: 2 },
    Header: { GenerationSoftware: { Vendor: "KiCad", Application: "Pcbnew", Version: "10.0.9" } }, FilesAttributes: inventory }));
  add(".drl", ["M48", "; DRILL file KiCad 10.0.9 date 2026-12-28T00:00:00",
    "; FORMAT={-:-/ absolute / metric / decimal}", "; #@! TF.CreationDate,2026-12-28T00:00:00Z",
    "; #@! TF.GenerationSoftware,Kicad,Pcbnew,10.0.9", "; #@! TF.FileFunction,MixedPlating,1,2", "FMAT,2", "METRIC",
    "; #@! TA.AperFunction,Plated,PTH,ViaDrill", "T1C0.500", "%", "G90", "G05", "T1", "X125Y-71", "X125Y-81", "M30"].join("\n"));
  return files;
}

test("independent X2 and Excellon readback catches copper, mask, profile, mode, polarity and drill damage", async () => {
  const { candidate } = await prepare("divider");
  const files = oracle();
  assert.deepEqual(readCam(candidate, files, "10.0.9"),
    { gerbers: 7, pads: 7, holes: 2, traces: 6, widthNm: 46e6, heightNm: 36e6 });
  for (const [suffix, before, after] of [
    ["-F_Cu.gtl", "rev?*%", "rev?*%%LMX*%"], ["-F_Cu.gtl", "rev?*%", "rev?*%%LR90*%"],
    ["-F_Cu.gtl", "rev?*%", "rev?*%%LS2*%"], ["-F_Cu.gtl", "rev?*%", "rev?*%%OFX1Y1*%"],
    ["-F_Cu.gtl", "rev?*%", "rev?*%\n%LMY*%"], ["-F_Cu.gtl", "rev?*%", "rev?*%\r%LMY*%"],
    ["-F_Cu.gtl", "0.32", "0.31"], ["-F_Cu.gtl", "/IN", "/OUT"], ["-F_Cu.gtl", "D01*", "D02*"],
    ["-F_Cu.gtl", "G01*", "G02*"], ["-B_Cu.gbl", "L2,Bot", "L1,Top"], ["-B_Cu.gbl", "M02*", ""],
    ["-F_Mask.gts", "Negative", "Positive"], ["-F_Mask.gts", "1X1.5", "1X1.6"],
    ["-Edge_Cuts.gm1", "146000000", "146000001"], [".drl", "METRIC", "INCH"],
    [".drl", "X125Y-71", "X125Y-81"], [".drl", "0.500", "0.450"], [".drl", "Plated,PTH", "NonPlated,NPTH"],
    ["-job.gbrjob", "divider-F_Cu", "divider-B_Cu"],
  ] as const) {
    const key = "divider" + suffix;
    const text = new TextDecoder().decode(files.get(key));
    assert(text.includes(before));
    const bad = new Map(files).set(key, Buffer.from(text.replace(before, after)));
    assert.throws(() => readCam(candidate, bad, "10.0.9"), /CAM mismatch/);
  }
  files.delete("divider.drl");
  assert.throws(() => readCam(candidate, files, "10.0.9"), /job/);
});

test("detached receipt rejects a stale profile and missing, failed or stale independent evidence", () => {
  const context = { mode: "bare", version: "10.0.9", route: sha("a"), profile: sha("b") } as const;
  for (const entry of [undefined, { status: "failed", route: context.route, file: "route.json" },
    { status: "passed", route: sha("stale"), file: "route.json" }]) {
    const manifest = Buffer.from(JSON.stringify({ schema: 1, approved: false, context,
      evidence: { connectivity: entry }, files: [{ name: "route.json", bytes: 2, sha256: sha("{}") }] }));
    const receipt = { ...context, manifest: sha(manifest) };
    const files = new Map([["manifest.json", manifest], ["route.json", Buffer.from("{}")]]);
    const current = { ...context, build: "10.0.9" };
    assert.throws(() => verify(receipt, current, files), /connectivity/);
    assert.throws(() => verify(receipt, { ...current, profile: sha("changed") }, files), /Stale profile/);
    files.set("route.json", Buffer.from("[]"));
    assert.throws(() => verify(receipt, current, files), /inventory/);
  }
});

test("the authorized CLI build must match both producers in every plot and drill file", async () => {
  const { candidate } = await prepare("divider");
  const build = cliBuild("10.0.9", "Application: kicad-cli\r\nVersion: 10.0.9+1, release build\r\n");
  assert.equal(build, "10.0.9+1");
  const files = new Map([...oracle()].map(([key, bytes]) =>
    [key, Buffer.from(Buffer.from(bytes).toString().replaceAll("10.0.9", build))]));
  assert.equal(readCam(candidate, files, build).holes, 2);
  // An internally consistent set from a different build still fails.
  assert.throws(() => readCam(candidate, files, "10.0.9+2"), /CAM mismatch in job/);
  for (const [name, before] of [
    ["divider-F_Cu.gtl", "PCBNEW 10.0.9+1"], ["divider-B_Cu.gbl", "Pcbnew,10.0.9+1"],
    ["divider.drl", "DRILL file KiCad 10.0.9+1"], ["divider.drl", "Kicad,Pcbnew,10.0.9+1"],
  ] as const) {
    const valid = files.get(name)!.toString();
    assert(valid.includes(before));
    for (const change of ["10.0.8+1", "10.0.9", "10.0.9+2", ""]) {
      const bad = Buffer.from(valid.replace(before, before.replace(build, change)));
      assert.throws(() => readCam(candidate, new Map(files).set(name, bad), build), /CAM mismatch/);
    }
  }
});

test("only unambiguous CLI release builds and a single matching Eeschema tool are accepted", () => {
  const banner = "Version: 10.0.9, release build";
  assert.equal(cliBuild("10.0.9", banner), "10.0.9");
  for (const bad of ["", banner + "\n" + banner, banner.replace("9", "8"), banner.replace("9", "9+1.2")])
    assert.throws(() => cliBuild("10.0.9", bad), /build/);
  const tool = '(tool "Eeschema 10.0.9+1")';
  const check = (line: string) => checkNetlistTool(Buffer.from("(export (design " + line + "))"), "10.0.9+1");
  check(tool);
  for (const bad of ["", tool + tool, tool.replace("9", "8"), tool.replace("+1", "+2"),
    tool.replace("+1", ""), tool.replace("Eeschema", "Pcbnew"), tool.replace(")", " extra)")])
    assert.throws(() => check(bad), /tool|producer/);
});

test("offline replay derives current expectations independently of both supplied records", async () => {
  for (const name of ["divider", "parallel"] as const) {
    const replay = await prepareReplay(name, "10.0.9", "10.0.9+1");
    const mode = name === "divider" ? "economic" : "bare";
    const other = mode === "economic" ? "bare" : "economic";
    const current: Context = { mode, route: (await prepare(name)).digest, profile: profileDigest(mode),
      version: "10.0.9", build: "10.0.9+1" };
    // Both records agree, even on deliberately stale fields. With the right
    // context this empty inventory must still fail at the evidence boundary.
    function attempt(change: Partial<Context>, approved = false) {
      const context = { ...current, ...change };
      const bytes = Buffer.from(JSON.stringify({ schema: 2, context, approved, files: [], evidence: {} }));
      return replay({ ...context, manifest: sha(bytes) }, new Map([["manifest.json", bytes]]));
    }
    assert.throws(() => attempt({}), /Missing, stale or failed connectivity/);
    assert.throws(() => attempt({}, true), /Invalid inspection context/);
    assert.throws(() => attempt({ route: sha("different") }), /Stale route/);
    assert.throws(() => attempt({ profile: profileDigest(other) }), /Stale profile/);
    assert.throws(() => attempt({ mode: other }), /Stale mode/);
    assert.throws(() => attempt({ version: "10.0.8", build: "10.0.8" }), /Stale version/);
    assert.throws(() => attempt({ build: "10.0.9+2" }), /Stale build/);
  }
  await assert.rejects(prepareReplay("divider", "10.0.8", "10.0.9+1"), /release and build mismatch/);
});
