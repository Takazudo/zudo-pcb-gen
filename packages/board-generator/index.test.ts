import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mmToNm as mm, objectId, request, revision, type Result } from "../contracts/index.ts";
import { parse } from "../kicad/index.ts";
import { example } from "./examples.ts";
import { generateBoard, updateBoard, type Generation, type Layout } from "./index.ts";
import { bindPads, encode } from "./render.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const json = (value: unknown) => encode(JSON.stringify(value));
const divider = () => example("divider");
function success(result: Result<Generation>) {
  assert(result.ok, JSON.stringify(result.diagnostics));
  assert.equal(result.diagnostics[0]?.code, "board.unverified");
  return result.snapshot;
}
function failure(result: Result<Generation>, code: string) {
  assert(!result.ok);
  assert.equal("snapshot" in result, false);
  assert.equal(result.diagnostics[0].code, code);
  assert(result.diagnostics[0].remedy);
}

const cases = {
  divider: {
    hash: "c11e2b71cd43843afe26279b468751b1e43a97e60ffeea10f1b9e9761bb6f550",
    thickness: "1.6", tracks: 6, vias: 2,
    pads: ["R1.1 /IN", "R1.2 /OUT", "R2.1 /OUT", "R2.2 /GND", "TP1.1 /IN", "TP2.1 /GND", "TP3.1 /OUT"],
  },
  parallel: {
    hash: "824302b123a0d5be677750f60fb9b10af03ebaf36ef84b297abc25c264fe607f",
    thickness: "1.2", tracks: 2, vias: 0,
    pads: ["C4.1 /SIGNAL", "C4.2 /RETURN", "R8.1 /RETURN", "R8.2 /SIGNAL"],
  },
};

for (const name of ["divider", "parallel"] as const) {
  test(name + " — independent terminal lists, paths, placement, repeatability and provenance", async () => {
    const { ticket, circuit, layout } = example(name);
    const expected = cases[name];
    const snapshot = success(await generateBoard(ticket, circuit, layout));
    const { pcb, board, compilation } = snapshot.data;
    assert.equal(hash(pcb.text), expected.hash);
    assert.equal(pcb.evidence.outputHash, expected.hash);
    assert.equal(pcb.evidence.optionsHash, hash(JSON.stringify(layout)));
    assert.deepEqual(pcb.evidence.input, await revision(ticket, snapshot.origins));
    for (const file of compilation.files) assert(snapshot.origins.some(o => o.hash === hash(file.text)));
    assert(!snapshot.origins.some(o => o.hash === expected.hash));
    assert.equal(board.thickness, mm(expected.thickness));
    assert.equal(board.vias.length, expected.vias);
    assert.equal(board.traces.length, expected.tracks);
    assert.deepEqual(board.stack.filter(l => l.type === "signal").map(l => l.name), ["F.Cu", "B.Cu"]);
    assert.deepEqual(board.outlines[0]!.points.map(p => [p.x, p.y]),
      [layout.outline.start, layout.outline.end].map(pair => pair.map(mm)));
    assert.deepEqual(board.footprints.flatMap(f => f.pads.map(p => `${f.ref}.${p.pin} ${p.net}`)).sort(), expected.pads);
    for (const f of board.footprints) {
      const part = compilation.circuit.components.find(c => c.ref === f.ref)!;
      assert.equal(f.path, "/" + compilation.identities.find(i => i.id === "component:" + part.id)!.uuid);
      assert.equal(f.library, compilation.circuit.footprints.find(fp => fp.id === part.footprint)!.libraryId);
      assert.equal(f.value, part.value);
    }
    const again = success(await generateBoard(ticket, circuit, layout));
    assert.deepEqual(again, snapshot);
    const author = JSON.parse(circuit.toString());
    for (const key of ["components", "nets", "symbols", "footprints"]) author[key].reverse();
    for (const n of author.nets) n.terminals.reverse();
    for (const s of author.symbols) s.pins.reverse();
    for (const f of author.footprints) f.pads.reverse();
    const reordered = success(await generateBoard(ticket, json(author), {
      ...layout, placements: layout.placements.toReversed(), segments: layout.segments.toReversed(),
      vias: layout.vias.toReversed(),
    }));
    assert.equal(reordered.data.pcb.text, pcb.text);
    assert.notEqual(reordered.revision.manifest, snapshot.revision.manifest);
  });
}

test("asymmetric front rotation and exact nm offsets use the top-view frame", async () => {
  const { ticket, circuit, layout } = example("parallel");
  const placements = layout.placements.map(p => ({
    ...p, clockwise: 90 as const, at: ["81.000001", p.at[1]] as const,
  }));
  const { board } = success(await generateBoard(ticket, circuit, { ...layout, placements, segments: [] })).data;
  const fp = board.footprints.find(f => f.ref === "R8")!;
  assert.equal(fp.angle, 90_000_000);
  assert.equal(fp.pads[0]!.angle, fp.angle);
  assert.deepEqual(fp.pads[0]!.centre, { frame: "board", x: 81_000_001, y: 81_000_000 });
  assert.equal(fp.pads[0]!.local.x, -1_000_000);
});

test("value, reference and net renames preserve placement, identities, outline, tracks and vias", async () => {
  const { ticket, circuit, layout } = divider();
  const before = success(await generateBoard(ticket, circuit, layout)).data;
  const pcb = encode(before.pcb.text);
  const author = JSON.parse(circuit.toString());
  author.components[0].value = "33k";
  author.components[0].ref = "R21";
  author.nets[1].name = "SENSE";
  const next = request(ticket.project, 1, 1);
  const result = updateBoard(next, json(author), { circuit, layout, pcb, receipt: before.receipt });
  // Caller buffers can change while Web Crypto is pending.
  circuit.fill(0);
  pcb.fill(0);
  const after = success(await result);
  assert.equal(after.revision.sequence, 1);
  assert(after.origins.some(o => o.source === "prior-pcb" && o.hash === hash(before.pcb.text)));
  assert.deepEqual(after.data.identities, before.identities);
  assert.deepEqual(after.data.layout, before.layout);
  const updated = after.data.board.footprints.find(f => f.ref === "R21")!;
  assert.equal(updated.value, "33k");
  assert.equal(updated.pads[1]!.net, "/SENSE");
  assert.equal(updated.path, before.board.footprints.find(f => f.ref === "R1")!.path);
  const oldCopper = before.pcb.text.slice(before.pcb.text.indexOf("(gr_rect"));
  assert(after.data.pcb.text.endsWith(oldCopper));
  assert(after.data.board.vias.every(v => v.net === "/SENSE"));
});

test("byte-equivalent PCB cannot substitute stale routed pin identities", async () => {
  const { ticket, circuit, layout } = divider();
  const original = success(await generateBoard(ticket, circuit, layout));
  const prior = { circuit, layout, pcb: encode(original.data.pcb.text), receipt: original.data.receipt };
  const author = JSON.parse(circuit.toString());
  author.symbols[0].pins[0].number = "2";
  author.symbols[0].pins[1].number = "1";
  for (const net of author.nets) {
    for (const t of net.terminals) {
      if (t.component === "upper" || t.component === "lower") t.pin = t.pin === "a" ? "b" : "a";
    }
  }
  const changed = json(author);
  const equivalent = success(await generateBoard(ticket, changed, layout));
  assert.equal(equivalent.data.pcb.text, original.data.pcb.text);
  assert.notEqual(equivalent.revision.manifest, original.revision.manifest);
  author.components[0].value = "33k";
  const next = request(ticket.project, 1, 1);
  failure(await updateBoard(next, json(author), prior), "board.routed-net");
  failure(await updateBoard(next, json(author), { ...prior, circuit: changed }), "board.receipt");
});

test("receipt is required, independently retained and checked before replay", async () => {
  const { ticket, circuit, layout } = divider();
  const { data } = success(await generateBoard(ticket, circuit, layout));
  const prior = { circuit, layout, pcb: encode(data.pcb.text) };
  const next = request(ticket.project, 1, 1);
  // Simulate an older JS caller and malformed or partially restored receipts.
  for (const receipt of [undefined, {}, { ...data.receipt, origins: data.receipt.origins.slice(1) },
    { ...data.receipt, revision: { ...data.receipt.revision, project: "parallel" } }]) {
    failure(await updateBoard(next, circuit, { ...prior, receipt: receipt as Generation["receipt"] }), "board.receipt");
  }
  const receipt = JSON.parse(JSON.stringify(data.receipt));
  failure(await updateBoard(next, circuit, { ...prior, receipt, circuit: encode("{") }), "board.receipt");
  const reordered = { ...layout, placements: layout.placements.toReversed() };
  failure(await updateBoard(next, circuit, { ...prior, receipt, layout: reordered }), "board.receipt");
  const pending = updateBoard(next, circuit, { ...prior, receipt });
  receipt.origins.length = 0;
  receipt.revision.sequence = 99;
  const restored = success(await pending);
  assert.deepEqual(restored.data.previousRevision, data.receipt.revision);
  assert.equal(restored.data.pcb.text, data.pcb.text);
});

test("consecutive updates retain the actual preceding manifest including its history", async () => {
  const { ticket, circuit, layout } = divider();
  const first = success(await generateBoard(ticket, circuit, layout));
  const author = JSON.parse(circuit.toString());
  author.components[0].value = "33k";
  const middle = json(author);
  const second = success(await updateBoard(request(ticket.project, 1, 1), middle,
    { circuit, layout, pcb: encode(first.data.pcb.text), receipt: first.data.receipt }));
  const fresh = success(await generateBoard(ticket, middle, layout));
  assert.equal(fresh.data.pcb.text, second.data.pcb.text);
  assert.notEqual(fresh.revision.manifest, second.revision.manifest);
  author.components[1].value = "22k";
  const third = success(await updateBoard(request(ticket.project, 2, 0), json(author), {
    circuit: middle, layout: second.data.layout, pcb: encode(second.data.pcb.text),
    receipt: structuredClone(second.data.receipt),
  }));
  assert.equal(third.origins.find(o => o.source === "prior-input")?.hash, second.revision.manifest);
  assert.deepEqual(third.data.previousRevision, second.revision);
  assert.equal(third.origins.find(o => o.source === "prior-pcb")?.hash, second.data.pcb.evidence.outputHash);
  assert.deepEqual(third.data.pcb.evidence.input, await revision(third.revision, third.origins));
});

test("remove and add unrouted terminals while other nets retain copper", async () => {
  const { ticket, circuit, layout } = divider();
  const partial = { ...layout, segments: layout.segments.filter(s => s.net !== "middle"), vias: [] };
  const before = success(await generateBoard(ticket, circuit, partial)).data;
  const author = JSON.parse(circuit.toString());
  author.components.pop();
  author.nets[1].terminals.pop();
  const smaller = json(author);
  const prior = { circuit, layout: partial, pcb: encode(before.pcb.text), receipt: before.receipt };
  const removed = success(await updateBoard(ticket, smaller, prior)).data;
  assert(!removed.identities.has(objectId("footprint:tap")));
  assert.equal(removed.board.footprints.length, 4);
  assert.deepEqual(removed.board.traces.map(t => t.uuid), before.board.traces.map(t => t.uuid));
  const reduced = { circuit: smaller, layout: removed.layout, pcb: encode(removed.pcb.text), receipt: removed.receipt };
  failure(await updateBoard(ticket, circuit, reduced), "board.layout");
  const restored = success(await updateBoard(ticket, circuit, reduced, [layout.placements.at(-1)!]));
  assert.equal(restored.data.pcb.text, before.pcb.text);
});

test("adding an earlier net renumbers native codes without reassigning existing copper", async () => {
  const { ticket, circuit, layout } = divider();
  const before = success(await generateBoard(ticket, circuit, layout)).data;
  const prior = { circuit, layout, pcb: encode(before.pcb.text), receipt: before.receipt };
  const author = JSON.parse(circuit.toString());
  const terminals = ["left", "right"].map((component, i) => {
    author.components.push({ id: component, ref: "TP" + (4 + i), symbol: "point", footprint: "probe", value: "AUX" });
    return { component, pin: "tip" };
  });
  author.nets.push({ id: "auxiliary", name: "AUX", terminals });
  const additions = [
    { component: "left", at: ["107", "87"], clockwise: 0 },
    { component: "right", at: ["141", "87"], clockwise: 0 },
  ] as const;
  const after = success(await updateBoard(ticket, json(author), prior, additions)).data;
  assert.match(before.pcb.text, /\(net 1 "\/GND"\)/);
  assert.match(after.pcb.text, /\(net 2 "\/GND"\)/);
  assert.equal(after.board.footprints.length, 7);
  const copper = (g: Generation) => [...g.board.traces, ...g.board.vias].map(({ origin, ...item }) => item);
  assert.deepEqual(copper(after), copper(before));
  const restored = success(await updateBoard(ticket, circuit,
    { circuit: json(author), layout: after.layout, pcb: encode(after.pcb.text), receipt: after.receipt }));
  assert.equal(restored.data.pcb.text, before.pcb.text);
});

test("routed removal, changed footprint, terminal swap and PCB drift are atomic failures", async () => {
  const { ticket, circuit, layout } = divider();
  const before = success(await generateBoard(ticket, circuit, layout)).data;
  const prior = { circuit, layout, pcb: encode(before.pcb.text), receipt: before.receipt };
  const author = JSON.parse(circuit.toString());
  author.components.pop();
  author.nets[1].terminals.pop();
  failure(await updateBoard(ticket, json(author), prior), "board.routed-net");
  const modified = JSON.parse(circuit.toString());
  modified.footprints[0].libraryId = "ZudoSynthetic:R_Narrow";
  failure(await updateBoard(ticket, json(modified), prior), "board.routed-net");
  const swapped = JSON.parse(circuit.toString());
  swapped.symbols[0].pins.reverse();
  swapped.symbols[0].pins[0].number = "1";
  swapped.symbols[0].pins[1].number = "2";
  failure(await updateBoard(ticket, json(swapped), prior), "board.routed-net");
  for (const text of [before.pcb.text.replace("(width 0.32)", "(width 0.4)"), before.pcb.text + "# custom\n"]) {
    failure(await updateBoard(ticket, circuit, { ...prior, pcb: encode(text) }), "board.diverged");
  }
  assert.equal(hash(before.pcb.text), cases.divider.hash);
  assert.deepEqual(prior.pcb, encode(before.pcb.text));
});

test("missing, ambiguous, unsupported and no-connect mappings never get guessed", async () => {
  const { ticket, circuit, layout } = divider();
  const author = JSON.parse(circuit.toString());
  author.footprints[0].libraryId = "Resistor_SMD:R_0805_2012Metric";
  failure(await generateBoard(ticket, json(author), layout), "board.library");
  author.footprints[0].libraryId = "ZudoSynthetic:C_Narrow";
  failure(await generateBoard(ticket, json(author), layout), "compiler.footprint");
  author.footprints[0].libraryId = "ZudoSynthetic:TestPad";
  failure(await generateBoard(ticket, json(author), layout), "circuit.duplicate");
  const missing = JSON.parse(circuit.toString());
  missing.components[0].footprint = "absent";
  failure(await generateBoard(ticket, json(missing), layout), "circuit.reference");
  const nc = JSON.parse(circuit.toString());
  nc.nets[1].terminals.pop();
  failure(await generateBoard(ticket, json(nc), layout), "circuit.open");
  nc.components.at(-1).nc = true;
  failure(await generateBoard(ticket, json(nc), layout), "circuit.unsupported");
  const duplicate = JSON.parse(circuit.toString());
  duplicate.nets[0].terminals.push(duplicate.nets[1].terminals.at(-1));
  failure(await generateBoard(ticket, json(duplicate), layout), "circuit.multiple");
});

test("distinct physical pad identities sharing a logical pin are retained", () => {
  const a = '(pad "1" (uuid "00000000-1111-4222-8333-444444444441"))';
  const b = '(pad "1" (uuid "00000000-1111-4222-8333-444444444442"))';
  const pin = { id: objectId("pin:p:point:tip"), component: "p", pin: "tip", number: "1", net: "common" };
  const member = (body: string) => parse(encode('(footprint "multi" ' + body + ')'));
  const pads = bindPads(member(a + b), [pin]);
  assert.deepEqual(pads.map(p => p.pin.net), ["common", "common"]);
  assert.notEqual(pads[0]!.key, pads[1]!.key);
  assert.throws(() => bindPads(member(a + a), [pin]), /Ambiguous physical/);
  assert.throws(() => bindPads(member(a + '(pad "1")'), [pin]), /Ambiguous physical/);
  assert.throws(() => bindPads(member(a), [pin, pin]), /ambiguous pin/);
  assert.throws(() => bindPads(member(""), [pin]), /No physical/);
  assert.throws(() => bindPads(member('(pad "NC")'), [pin]), /Missing or ambiguous/);
});

test("closed constraints, physical extents, invalid copper and unsupported layers", async () => {
  const { ticket, circuit, layout } = divider();
  const p = layout.placements[0]!, v = layout.vias[0]!, s = layout.segments[0]!;
  for (const patch of [
    { version: 2 }, { rotate: false }, { stackup: { ...layout.stackup, thickness: "0" } },
    { stackup: { ...layout.stackup, layers: ["F.Cu", "In1.Cu", "B.Cu"] } },
    { outline: { start: ["100", "0"], end: ["99", "12"] } },
    { placements: [p, ...layout.placements] }, { placements: [] },
    ...[{ at: ["107.0000001", "71"] }, { at: ["100.6", "71"] }, { clockwise: 45 },
      { at: ["117", "71"] }, { at: ["9999999999", "71"] }, { component: "ghost" }].map(change =>
      ({ placements: [{ ...p, ...change }, ...layout.placements.slice(1)] })),
    { vias: [{ ...v, drill: "1" }] }, { vias: [v, v] }, { segments: [{ ...s, layer: "F.Mask" }] },
    { segments: [{ ...s, net: "middle" }] }, { segments: [{ ...s, net: "unknown" }] },
    { segments: [{ ...s, end: s.start }] }, { segments: [{ ...s, width: "-1" }] },
  ]) failure(await generateBoard(ticket, circuit, { ...layout, ...patch } as Layout), "board.layout");
});
