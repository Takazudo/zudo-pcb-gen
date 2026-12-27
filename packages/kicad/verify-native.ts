// Opt-in, trusted synthetic projects only. Run separately from the PR tests.
// Pass the explicit resource inventory relative to a disposable working directory.
import assert from "node:assert/strict";
import { lstat, readFile } from "node:fs/promises";
import { projectId, request } from "../contracts/index.ts";
import { importProject, previewValue } from "./index.ts";
import { checkName } from "./project.ts";
import { inspectSynthetic } from "./native.ts";

const [cli, stem, reference, ...names] = process.argv.slice(2);
if (!cli || !stem || !reference || !names.length) throw Error("Expected CLI, root stem, reference and files");
const files = new Map<string, Uint8Array>();
for (const name of names) {
  checkName(name);
  const segments = name.split("/");
  for (let i = 1; i <= segments.length; i++) {
    if ((await lstat(segments.slice(0, i).join("/"))).isSymbolicLink()) throw Error("No symlinks");
  }
  if (!(await lstat(name)).isFile()) throw Error("Expected regular file");
  files.set(name, new Uint8Array(await readFile(name)));
}
const ticket = (sequence: number) => request(projectId("synthetic"), 1, sequence);
const result = await importProject(ticket(0), stem, files);
assert(result.ok);
const { board, sheets, original } = result.snapshot.data;
assert(board && sheets.length);
const pcb = stem + ".kicad_pcb", sch = stem + ".kicad_sch";
const copies = new Map([...files.keys()].map(key => [key, original(key)]));
assert.deepEqual(copies, files);
const [part, ...others] = board.footprints.filter(fp => fp.ref === reference);
assert(part?.uuid && !others.length && part.value);
const symbol = sheets.flatMap(s => s.symbols).find(s => s.reference === reference);
assert(symbol?.uuid && symbol.verifiedInstance && symbol.origin.source === result.snapshot.data.documents.get(sch)?.origin.source);
assert.equal(part.value, symbol.value);
const [via] = board.vias;
assert(via?.origin.span && via.net && board.vias.length === 1, "Use a single essential via");
const [start, end] = via.origin.span;
const raw = original(pcb);
const cut = Buffer.concat([raw.subarray(0, start), raw.subarray(end)]);
const replacement = part.value + "_verification";
const updated = previewValue(raw, part.uuid, replacement);

async function run(seq: number, inputs: Map<string, Uint8Array>) {
  const proof = await inspectSynthetic(cli!, ticket(seq), stem!, inputs);
  assert.deepEqual(proof.erc.findings, []);
  assert.deepEqual(proof.differences, { missing: [], extra: [] });
  assert(proof.logic.terminals.length > 0);
  console.log(JSON.stringify({ seq, version: proof.version,
    artifacts: proof.artifacts.map(({ name, generated, args, status }) => ({ name, generated, args, status })),
    ignored: { erc: proof.erc.ignored, drc: proof.drc.ignored },
    findings: proof.drc.findings.map(f => [f.code, f.section, f.items.map(i => i.uuid)]) }));
  return proof;
}
const clean = await run(1, copies);
assert.deepEqual(clean.drc.findings, []);
assert.equal(clean.logic.parts.find(p => p.ref === reference)?.value, part.value);

const open = await run(2, new Map(copies).set(pcb, cut));
const conductors = new Set([
  ...board.traces.filter(t => t.net === via.net).map(t => t.uuid),
  ...board.footprints.flatMap(fp => fp.pads.filter(p => p.net === via.net).map(p => p.uuid)),
]);
assert(open.drc.findings.some(f => !f.excluded && f.section === "unconnected_items" &&
  f.code === "kicad.drc.unconnected_items" && f.items.some(i => conductors.has(i.uuid))));
const wrong = await run(3, new Map(copies).set(pcb, updated));
assert(wrong.drc.findings.some(f => !f.excluded && f.section === "schematic_parity" &&
  f.code === "kicad.drc.footprint_symbol_mismatch" && f.items.some(i => i.uuid === part.uuid)));

const fixed = await run(4, new Map(copies).set(pcb, updated).set(sch, previewValue(original(sch), symbol.uuid, replacement)));
assert.deepEqual(fixed.drc.findings, []);
assert.equal(fixed.logic.parts.find(p => p.ref === reference)?.value, replacement);
assert.deepEqual(fixed.logic.terminals, clean.logic.terminals);
for (const [name, bytes] of files) assert.deepEqual(new Uint8Array(await readFile(name)), bytes);
console.log("Native fixture checks complete");
