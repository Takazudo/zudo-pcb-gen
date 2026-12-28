import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { example } from "../packages/board-generator/examples.ts";
import { updateBoard } from "../packages/board-generator/index.ts";
import { inspectCopper } from "../packages/connectivity/index.ts";
import { request } from "../packages/contracts/index.ts";
import { assemblyFiles, comparePositions, preflight } from "../packages/fabrication/jlcpcb.ts";
import { prepare } from "../packages/fabrication/recipes.ts";
import { importProject } from "../packages/kicad/index.ts";
import { readScene } from "../packages/scene/index.ts";
import { generated, pairBoard } from "../packages/schematic-layout/source.ts";
import { layout } from "../packages/schematic-layout/index.ts";

// Always cross the file boundary. A mutated board must still parse before
// we can attribute a failure to its geometry or assignments.
async function inspect(candidate, text = candidate.pcb.text) {
  const { compilation, pcb } = candidate;
  const name = compilation.circuit.project;
  const files = new Map(compilation.files.map(f => [f.name, Buffer.from(f.text)]));
  files.set(pcb.name, Buffer.from(text));
  assert.equal(files.size, 8);
  const result = await importProject(request(name, 2, 0), name, files);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  const project = result.snapshot.data;
  for (const [path, bytes] of files) assert.deepEqual(Buffer.from(project.original(path)), bytes);
  // Pin pairing uses the logical design and cannot detect a changed sheet value.
  // Compare every imported occurrence without depending on symbol order.
  assert.equal(project.sheets.length, 1);
  assert.deepEqual(
    project.sheets[0].symbols.map(s => [s.reference, s.value]).sort(),
    compilation.circuit.components.map(c => [c.ref, c.value]).sort(),
    "Imported schematic values differ from the compiled circuit",
  );
  const { board, documents } = project;
  const graph = inspectCopper(board, result.diagnostics, documents.get(pcb.name));
  return { board, graph, sheet: generated(compilation.circuit), bytes: files.get(pcb.name) };
}

function change(source, before, after) {
  const result = source.replace(before, after);
  assert.notEqual(result, source, "Fault did not change the fixture");
  return result;
}

// Hand-counted terminal assignments and stock extents for the two recipes.
const controls = {
  divider: {
    nets: { IN: ["R1.1", "TP1.1"], OUT: ["R1.2", "R2.1", "TP3.1"], GND: ["R2.2", "TP2.1"] },
    bounds: [100, 60, 146, 96], models: ["R1", "R2", "TP1", "TP2", "TP3"], tracks: 6,
  },
  parallel: {
    nets: { SIGNAL: ["C4.1", "R8.2"], RETURN: ["C4.2", "R8.1"] },
    bounds: [70, 75, 92, 105], models: ["C4", "R8"], tracks: 2,
  },
};

for (const [name, expected] of Object.entries(controls)) {
  test(name + " routed bytes agree across schematic, copper and 3D with missing models", async () => {
    const { candidate, approved, incomplete, provenance } = await prepare(name);
    assert.equal(approved, false);
    assert.deepEqual(incomplete, []);
    const { board, graph, sheet, bytes } = await inspect(candidate);
    const hash = createHash("sha256").update(bytes).digest("hex");
    assert.equal(provenance.output, hash);
    assert.equal(candidate.receipt.outputHash, hash);
    const links = pairBoard(sheet, board, "local");
    const drawing = layout(sheet);
    const logical = {};
    assert.equal(drawing.wires.length, Object.keys(expected.nets).length);
    for (const { signal, taps } of drawing.wires) {
      logical[signal.name] = taps.map(({ pin }) => {
        const pads = links.onBoard(pin);
        assert.equal(pads.length, 1);
        assert.equal(links.onSheet(pads[0]), pin);
        const part = sheet.parts.find(p => p.pins.includes(pin));
        const fp = board.footprints.find(f => f.pads.includes(pads[0]));
        assert.deepEqual([fp.ref, fp.value, pads[0].pin], [part.ref, part.value, pin.number]);
        return part.ref + "." + pin.number;
      }).sort();
    }
    assert.deepEqual(logical, expected.nets);
    assert.equal(graph.limited.size, 0);
    assert.equal(graph.nets.size, Object.keys(expected.nets).length);
    for (const [net, pins] of Object.entries(expected.nets)) {
      const view = graph.nets.get("/" + net);
      assert.deepEqual(view.pads.map(p => p.ref + "." + p.pin).sort(), pins);
      assert.equal(view.groups.length, 1);
      assert.equal(view.islands.length, 1);
    }
    const scene = await readScene(bytes);
    assert.deepEqual(scene.bounds, expected.bounds);
    assert.equal(scene.traces.length, expected.tracks);
    assert.deepEqual(scene.models.filter(m => m.fallback).map(m => m.ref).sort(), expected.models);
    assert.ok(scene.warnings.some(w => w.includes("Missing models")));
    const result = preflight(board, name === "divider" ? "economic" : "bare");
    assert.deepEqual(result.findings, []);
    assert.ok(result.unresolved.length > 0);
    assert.equal(result.approved, false);
  });
}

test("missing via opens the tap despite unchanged logical pins, only stored copper bridges it", async () => {
  const { candidate } = await prepare("divider");
  const cut = change(candidate.pcb.text, /\(via \(at 125 81\)[^]*?\(uuid "[^"]+"\)\)/, "");
  const ring = "(pts (xy 124 70) (xy 126 70) (xy 126 88) (xy 124 88))";
  for (const [kind, connected] of [["", false], ["polygon", false], ["filled_polygon", true]]) {
    const zone = '(zone (net 2) (layer "F.Cu") (' + kind + ' (layer "F.Cu") ' + ring + '))';
    const { board, graph, sheet } = await inspect(candidate, kind ? change(cut, /\)\s*$/, zone + ")") : cut);
    assert.equal(board.vias.length, 1);
    assert.equal(board.zones.length, kind ? 1 : 0);
    pairBoard(sheet, board, "local");
    const out = graph.nets.get("/OUT");
    const id = ref => out.pads.find(p => p.ref === ref && p.net === "/OUT").id;
    const path = out.path(id("R1"), id("TP3"));
    assert.equal(out.groups.length, connected ? 1 : 2);
    if (connected) assert.ok(path.items.some(item => item.kind === "pour"));
    else assert.equal(path, undefined);
    if (kind) assert.deepEqual(preflight(board, "bare").findings, ["Unsupported routing geometry"]);
  }
});

test("cross-net contact leaves both net groups intact but trips the bounded clearance check", async () => {
  const { candidate } = await prepare("parallel");
  const bridge = '(segment (start 80 90) (end 82 90) (width 0.32) (layer "F.Cu") (net 2))';
  const { board, graph } = await inspect(candidate, change(candidate.pcb.text, /\)\s*$/, bridge + ")"));
  assert.equal(board.traces.length, 3);
  for (const net of ["/RETURN", "/SIGNAL"]) assert.equal(graph.nets.get(net).groups.length, 1);
  const check = preflight(board, "bare");
  assert.equal(check.approved, false);
  assert.match(check.findings[0], /^Clearance between track:.* and track:/);
});

test("two lands can share a pin but a conflicting assignment blocks pairing", async () => {
  const { candidate } = await prepare("parallel");
  const pad = '(pad "1" smd rect (at -3 0 0) (size 0.8 1) (layers "F.Cu") (net 2 "/RETURN"))';
  const extra = change(candidate.pcb.text, '(pad "1"', pad + '\n    (pad "1"');
  const { sheet, board, graph } = await inspect(candidate, extra);
  const pin = sheet.parts.find(p => p.ref === "R8").pins.find(p => p.number === "1");
  const links = pairBoard(sheet, board, "local");
  const lands = links.onBoard(pin);
  assert.equal(lands.length, 2);
  assert.deepEqual(lands.map(p => p.centre.x).sort(), [78e6, 80e6]);
  for (const p of lands) assert.equal(links.onSheet(p), pin);
  assert.equal(graph.nets.get("/RETURN").groups.length, 2);
  const conflict = await inspect(candidate, change(extra, pad, pad.replace('2 "/RETURN"', '1 "/SIGNAL"')));
  assert.throws(() => pairBoard(conflict.sheet, conflict.board, "local"), /Board terminal mismatch/);
});

test("a value changed only in the emitted schematic fails re-import comparison", async () => {
  const { candidate } = await prepare("parallel");
  const altered = structuredClone(candidate);
  const file = altered.compilation.files.find(f => f.name === "parallel.kicad_sch");
  file.text = change(file.text, '(property "Value" "47k"', '(property "Value" "22k"');
  await assert.rejects(inspect(altered), {
    code: "ERR_ASSERTION",
    actual: [["C4", "100nF"], ["R8", "22k"]],
    expected: [["C4", "100nF"], ["R8", "47k"]],
  });
});

test("board-only value and rotation errors disagree with independent placement rows", async () => {
  const { candidate } = await prepare("parallel");
  const positions = Buffer.from('Ref,Val,Package,PosX,PosY,Rot,Side\n' +
    '"C4","100nF","C_Narrow",81.0,-97.0,180.0,top\n"R8","47k","R_Narrow",81.0,-82.0,0.0,top\n');
  const original = await inspect(candidate);
  comparePositions(original.board, positions, assemblyFiles(original.board));
  for (const [before, after, groups] of [
    ['"47k"', '"22k"', 1],
    ["(at 81 97 -180)", "(at 81 97 0)", 2],
  ]) {
    const { board, graph, sheet } = await inspect(candidate, change(candidate.pcb.text, before, after));
    pairBoard(sheet, board, "local");
    assert.throws(() => comparePositions(board, positions, assemblyFiles(board)), /Native placement mismatch/);
    assert.equal(graph.nets.get("/SIGNAL").groups.length, groups);
  }
});

test("accepted value update keeps the route and refuses the now obsolete PCB", async () => {
  const { candidate } = await prepare("parallel");
  const { circuit, ticket } = example("parallel");
  const prior = { circuit, pcb: Buffer.from(candidate.pcb.text), layout: candidate.layout, receipt: candidate.receipt };
  const revised = Buffer.from(change(circuit.toString(), '"47k"', '"22k"'));
  const next = await updateBoard(request(ticket.project, 1, 2), revised, prior);
  assert.ok(next.ok, JSON.stringify(next.diagnostics));
  const current = next.snapshot.data;
  assert.deepEqual(current.previousRevision, prior.receipt.revision);
  assert.equal(current.pcb.text, change(candidate.pcb.text, '"47k"', '"22k"'));
  assert.match(assemblyFiles((await inspect(current)).board).bom, /22k,R8,R_Narrow/);
  const stale = await updateBoard(request(ticket.project, 1, 3), revised, {
    ...prior, circuit: revised, receipt: current.receipt, layout: current.layout,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostics[0].code, "board.diverged");
  assert.equal("snapshot" in stale, false);
  assert.equal(prior.pcb.toString(), candidate.pcb.text);
});

test("divider scene holes register with absolute Y-up drill hits, even with an offset outline", async () => {
  const { candidate } = await prepare("divider");
  const scene = await readScene(Buffer.from(candidate.pcb.text));
  const hits = scene.holes.map(([x, y, w, h]) => [x, -y, w, h]).sort((a, b) => b[1] - a[1]);
  assert.deepEqual(hits, [[125, -71, 0.5, 0.5], [125, -81, 0.5, 0.5]]);
  const centres = candidate.board.vias.map(v => [v.centre.x / 1e6, -v.centre.y / 1e6])
    .sort((a, b) => b[1] - a[1]);
  assert.deepEqual(centres, [[125, -71], [125, -81]]);
});
