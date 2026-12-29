import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { example } from "../board-generator/examples.ts";
import { generateBoard, type Layout } from "../board-generator/index.ts";
import { request } from "../contracts/index.ts";
import { defaults, route } from "./index.ts";
import { startRoute } from "./session.ts";

async function setup(name: "parallel" | "divider", modify?: (l: Layout) => Layout) {
  const { ticket, circuit, layout: source } = example(name);
  const layout = modify ? modify(source) : { ...source, segments: [], vias: [] };
  const initial = await generateBoard(ticket, circuit, layout);
  assert(initial.ok, JSON.stringify(initial.diagnostics));
  const { receipt, pcb } = initial.snapshot.data;
  return { ticket: request(ticket.project, 1, 1), previous: { circuit, layout, receipt, pcb: Buffer.from(pcb.text) } };
}

test("both automatic routes use exact pad centres and stable identities, independent of cancellation", async () => {
  for (const name of ["parallel", "divider"] as const) {
    const { ticket, previous } = await setup(name);
    const before = Buffer.from(previous.pcb);
    const first = await route(ticket, previous);
    const second = await route(ticket, previous);
    assert.deepEqual(first.incomplete, []);
    assert.equal(first.approved, false);
    assert.equal(first.digest, second.digest);
    assert.equal(first.candidate.pcb.text, second.candidate.pcb.text);
    assert.equal(first.provenance.output, createHash("sha256").update(first.candidate.pcb.text).digest("hex"));
    assert.deepEqual(previous.pcb, before);
    assert.equal(first.provenance.added.length, name === "parallel" ? 2 : 5);
    if (name === "parallel") {
      assert.deepEqual(first.candidate.board.traces.map(t => [t.net, t.start.x, t.start.y, t.end.x, t.end.y]).sort(),
        [["/RETURN", 80e6, 82e6, 80e6, 97e6], ["/SIGNAL", 82e6, 82e6, 82e6, 97e6]]);
    }
    const cancelled = new AbortController();
    const pending = route(ticket, previous, { signal: cancelled.signal });
    cancelled.abort();
    await assert.rejects(pending, /abort/i);
  }
});

test("preserve the existing segment bytes and reject edited or locked native boards", async () => {
  const { ticket, previous } = await setup("parallel", l => ({ ...l, segments: l.segments.slice(0, 1) }));
  const fixed = previous.pcb.toString().match(/\(segment[^]*?\(uuid "[^"]+"\)\)/)![0];
  const routed = await route(ticket, previous);
  assert(routed.candidate.pcb.text.includes(fixed));
  assert.equal(routed.provenance.added.length, 1);
  assert.deepEqual(routed.provenance.previous, previous.receipt.revision);
  const lock = previous.pcb.toString().replace("(segment", "(segment (locked yes)");
  await assert.rejects(route(ticket, { ...previous, pcb: Buffer.from(lock) }), /differs/);
  await assert.rejects(route(ticket, { ...previous, layout: { ...previous.layout, segments: [] } }), /prior inputs/);
});

test("interactive layer changes leave a partial candidate, never an implicit completion", async () => {
  const { ticket, previous } = await setup("divider");
  const stroke = { from: "R1.2", to: "TP3.1", bends: [
    { at: ["125", "71"], via: true }, { at: ["125", "81"], via: true },
  ] } as const;
  const result = await route(ticket, previous, { stroke });
  assert.deepEqual(result.incomplete.sort(), ["/GND", "/IN", "/OUT"]);
  assert.deepEqual(result.candidate.board.vias.map(v => [v.centre.x, v.centre.y]).sort(),
    [[125e6, 71e6], [125e6, 81e6]]);
  assert.equal(result.candidate.board.traces.filter(t => t.layer === "B.Cu").length, 1);
  await assert.rejects(route(ticket, previous, { stroke: { ...stroke, to: "TP2.1" } }), /distinct pads/);
  await assert.rejects(route(ticket, previous, { stroke: { ...stroke, bends: [] } }), /orthogonal/);
  await assert.rejects(route(ticket, previous, { stroke: { ...stroke,
    bends: [{ at: ["125", "71"], via: true }] } }), /front/);
});

test("edge, crossing and exact gap detection with no narrower retry", async () => {
  const { ticket, previous } = await setup("parallel");
  const stroke = { from: "R8.1", to: "C4.2", bends: [] };
  for (const [x, expected] of [["70", /edge/], ["82", /pad:R8.2/], ["81.190001", /pad:R8.2/]] as const) {
    await assert.rejects(route(ticket, previous, { stroke: { ...stroke,
      bends: [{ at: [x, "82"] }, { at: [x, "97"] }] } }), expected);
  }
  const atGap = await route(ticket, previous, { stroke: { ...stroke,
    bends: [{ at: ["81.19", "82"] }, { at: ["81.19", "97"] }] } });
  assert.equal(atGap.candidate.board.traces.length, 3);
  await assert.rejects(route(ticket, previous, { rules: { ...defaults, width: "0.2" } }), /minimum/);
  await assert.rejects(route(ticket, previous, { rules: { ...defaults, clearance: "2" } }), /Clearance/);
  await assert.rejects(route(ticket, previous, { rules: { ...defaults, via: "0.6" } }), /minimum/);
});

test("bounded search detours around a fixed foreign-net stub and reports an isolated island", async () => {
  const { ticket, previous } = await setup("parallel", l => ({ ...l, segments: [
    { id: "stub", start: ["79.8", "90"], end: ["80.2", "90"], layer: "F.Cu", width: "0.3", net: "high" },
  ] }));
  const result = await route(ticket, previous);
  assert(result.attempts > 2 && result.blockers.some(s => s.startsWith("track:")));
  assert.deepEqual(result.incomplete, ["/SIGNAL"]);
  assert.equal(result.candidate.board.traces.filter(t => t.net === "/RETURN").length, 3);
});

test("gesture undo, redo, superseding a preview and cancellation cannot change the accepted board", async () => {
  const { ticket, previous } = await setup("divider");
  const gesture = startRoute(ticket, previous, "R1.2");
  gesture.add({ at: ["125", "71"], via: true });
  gesture.add({ at: ["125", "81"], via: true });
  const old = gesture.preview("TP3.1");
  gesture.undo();
  await assert.rejects(old, /abort/i);
  assert.equal(gesture.bends.length, 1);
  gesture.redo();
  const result = await gesture.preview("TP3.1");
  assert.equal(result.candidate.board.vias.length, 2);
  assert.equal(previous.layout.vias.length, 0);
  gesture.undo();
  gesture.add({ at: ["125", "78"], via: true });
  gesture.redo();
  assert.equal(gesture.bends.at(-1)!.at[1], "78");
  const pending = gesture.preview("TP3.1");
  gesture.cancel();
  await assert.rejects(pending, /abort/i);
  await assert.rejects(gesture.preview("TP3.1"), /ended/);
});

test("rotated RC terminals route on their transformed centres without changing accepted bytes", async () => {
  const { ticket, previous } = await setup("parallel", l => ({ ...l, segments: [], placements: [
    { component: "bleed", at: ["75", "86"], clockwise: 90 },
    { component: "shunt", at: ["87", "86"], clockwise: 270 },
  ] }));
  const bytes = Buffer.from(previous.pcb);
  const result = await route(ticket, previous);
  assert.deepEqual(result.candidate.layout.segments.map(s => [s.net, s.start, s.end]).sort(), [
    ["high", ["75", "87"], ["87", "87"]],
    ["low", ["75", "85"], ["87", "85"]],
  ]);
  assert.deepEqual(result.incomplete, []);
  assert.equal(result.approved, false);
  assert.deepEqual(previous.pcb, bytes);
});

test("a moved third terminal joins the correct existing group and replay adds no copper", async () => {
  const { ticket, previous } = await setup("divider", l => ({
    ...l, placements: l.placements.map(p => p.component === "tap" ? { ...p, at: ["123", "88"] } : p),
    segments: l.segments.filter(s => s.id === "east" || s.id === "west"), vias: [],
  }));
  const first = await route(ticket, previous);
  assert.deepEqual(first.incomplete, []);
  const { layout, pcb, receipt } = first.candidate;
  const middle = layout.segments.filter(s => s.net === "middle");
  assert(middle.some(s => s.end[0] === "123" && s.end[1] === "88"));
  for (const segment of previous.layout.segments) assert(middle.some(s => s.id === segment.id));
  const accepted = { circuit: previous.circuit, layout, receipt, pcb: Buffer.from(pcb.text) };
  const again = await route(request(ticket.project, 1, 2), accepted);
  assert.equal(again.candidate.pcb.text, pcb.text);
  assert.deepEqual(again.provenance.added, []);
  assert.equal(again.attempts, 0);
  assert.equal(again.approved, false);
});

test("an obstructed search cannot change the fixed board or silently switch layers", async () => {
  const { ticket, previous } = await setup("parallel", l => ({ ...l, segments: [
    { id: "barrier", start: ["71", "90"], end: ["91", "90"], layer: "F.Cu", width: "0.3", net: "high" },
  ] }));
  const before = structuredClone(previous);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(route(ticket, previous), /No clear path for R8[.]1 to C4[.]2 blocked by track:/);
    assert.deepEqual(structuredClone(previous), before);
  }
});
