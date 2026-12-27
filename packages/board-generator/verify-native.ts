// Node-only opt-in qualification. The only accepted inputs are the two
// reviewed circuit fixtures, the recipes here and an authorized CLI path.
import assert from "node:assert/strict";
import { request, type Result } from "../contracts/index.ts";
import { previewValue } from "../kicad/index.ts";
import { inspectSynthetic } from "../kicad/native.ts";
import { sha256 } from "../circuit/index.ts";
import { example } from "./examples.ts";
import { generateBoard, updateBoard, type Generation } from "./index.ts";
import { encode } from "./render.ts";

const cli = process.argv[2];
if (!cli || process.argv.length !== 3) throw Error("Pass --describe or an authorized absolute kicad-cli path.");
const dry = cli === "--describe";
const divider = example("divider");
const parallel = example("parallel");
const expected = {
  divider: ["R1.1 /IN", "R1.2 /OUT", "R2.1 /OUT", "R2.2 /GND", "TP1.1 /IN", "TP2.1 /GND", "TP3.1 /OUT"],
  parallel: ["C4.1 /SIGNAL", "C4.2 /RETURN", "R8.1 /RETURN", "R8.2 /SIGNAL"],
};

function get(result: Result<Generation>) {
  assert(result.ok, JSON.stringify(result.diagnostics));
  return result.snapshot.data;
}

let sequence = 0;
async function inspect(label: string, data: Generation, boardBytes = encode(data.pcb.text)) {
  const { compilation, pcb } = data;
  const project = pcb.evidence.input.project;
  const files = new Map(compilation.files.map(f => [f.name, encode(f.text)]));
  files.set(pcb.name, boardBytes);
  console.log(JSON.stringify({ label, project, generation: pcb.evidence, testBoard: await sha256(boardBytes),
    files: compilation.files.map(f => [f.name, f.evidence.outputHash]) }));
  if (dry) return;
  const proof = await inspectSynthetic(cli!, request(project, 1, ++sequence), project, files);
  console.log(JSON.stringify({ label, version: proof.version,
    artifacts: proof.artifacts.map(({ name, generated, args, status }) => ({ name, generated, args, status })),
    ignored: { erc: proof.erc.ignored, drc: proof.drc.ignored },
    findings: proof.drc.findings.map(f => [f.code, f.section, f.items.map(i => i.uuid)]) }));
  assert.deepEqual(proof.erc.findings, []);
  assert.deepEqual(proof.differences, { missing: [], extra: [] });
  const rows = proof.logic.terminals.map(t => `${t.ref}.${t.pin} ${t.net}`).sort();
  assert.deepEqual(rows, project === "divider" ? expected.divider : expected.parallel);
  const parts = proof.logic.parts.map(p => [p.ref, p.value, p.footprint]).sort();
  assert.deepEqual(parts, data.board.footprints.map(f => [f.ref, f.value, f.library]).sort());
  const drc = proof.artifacts.find(a => a.name === "drc.json")!;
  if (label === "missing-via" || label === "wrong-value") {
    assert.equal(drc.status, 5);
    const cut = label === "missing-via";
    const section = cut ? "unconnected_items" : "schematic_parity";
    const code = cut ? "kicad.drc.unconnected_items" : "kicad.drc.footprint_symbol_mismatch";
    const objects = cut ? data.board.traces.filter(t => t.net === "/OUT") :
      data.board.footprints.filter(f => f.ref === "R1");
    assert(proof.drc.findings.some(f => !f.excluded && f.section === section && f.code === code &&
      f.items.some(i => objects.some(o => o.uuid === i.uuid))));
  } else {
    assert.equal(drc.status, 0);
    assert.deepEqual(proof.drc.findings, []);
  }
}

const clean = get(await generateBoard(divider.ticket, divider.circuit, divider.layout));
const rc = get(await generateBoard(parallel.ticket, parallel.circuit, parallel.layout));
const pcb = encode(clean.pcb.text);
const part = clean.board.footprints.find(f => f.ref === "R1")!;
const via = clean.board.vias.find(v => v.centre.y === 81_000_000)!;
const [start, end] = via.origin.span!;
const cut = new Uint8Array([...pcb.slice(0, start), ...pcb.slice(end)]);
const wrong = previewValue(pcb, part.uuid!, "33k");
const author = JSON.parse(divider.circuit.toString());
author.components.find((p: { id: string }) => p.id === "upper").value = "33k";
const updated = get(await updateBoard(request(divider.ticket.project, 1, 1),
  encode(JSON.stringify(author)), { ...divider, pcb, receipt: clean.receipt }));
assert.deepEqual(encode(updated.pcb.text), wrong);
await inspect("divider", clean);
await inspect("parallel", rc);
await inspect("incremental", updated);
await inspect("missing-via", clean, cut);
await inspect("wrong-value", clean, new Uint8Array(wrong));
console.log(dry ? "Native checks NOT RUN" : "All five native checks completed");
