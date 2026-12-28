// Node-only opt-in qualification. The only accepted inputs are the two
// reviewed circuit fixtures, the recipes here and an authorized CLI path.
import { release } from "node:os";
import assert from "node:assert/strict";
import { request, type Result } from "../contracts/index.ts";
import { previewValue } from "../kicad/index.ts";
import { diagnostics, inspectSynthetic } from "../kicad/native.ts";
import { sha256 } from "../circuit/index.ts";
import { example } from "./examples.ts";
import { generateBoard, updateBoard, type Generation } from "./index.ts";
import { encode } from "./render.ts";

const expected = {
  divider: ["R1.1 /IN", "R1.2 /OUT", "R2.1 /OUT", "R2.2 /GND", "TP1.1 /IN", "TP2.1 /GND", "TP3.1 /OUT"],
  parallel: ["C4.1 /SIGNAL", "C4.2 /RETURN", "R8.1 /RETURN", "R8.2 /SIGNAL"],
};

function get(result: Result<Generation>) {
  assert(result.ok, JSON.stringify(result.diagnostics));
  return result.snapshot.data;
}

function validate(label: string, data: Generation, proof: Awaited<ReturnType<typeof inspectSynthetic>>) {
  const project = data.pcb.evidence.input.project;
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

const labels = ["divider", "parallel", "incremental", "missing-via", "wrong-value"] as const;

async function prepare(label: typeof labels[number]) {
  const recipe = example(label === "parallel" ? "parallel" : "divider");
  const clean = get(await generateBoard(recipe.ticket, recipe.circuit, recipe.layout));
  const pcb = encode(clean.pcb.text);
  if (label === "missing-via") {
    const via = clean.board.vias.find(v => v.centre.y === 81_000_000)!;
    const [start, end] = via.origin.span!;
    return { data: clean, boardBytes: new Uint8Array([...pcb.slice(0, start), ...pcb.slice(end)]) };
  }
  if (label === "divider" || label === "parallel") return { data: clean, boardBytes: pcb };
  const part = clean.board.footprints.find(f => f.ref === "R1")!;
  const wrong = previewValue(pcb, part.uuid!, "33k");
  if (label === "wrong-value") return { data: clean, boardBytes: new Uint8Array(wrong) };
  const author = JSON.parse(recipe.circuit.toString());
  author.components.find((p: { id: string }) => p.id === "upper").value = "33k";
  const updated = get(await updateBoard(request(recipe.ticket.project, 1, 1),
    encode(JSON.stringify(author)), { ...recipe, pcb, receipt: clean.receipt }));
  assert.deepEqual(encode(updated.pcb.text), wrong);
  return { data: updated, boardBytes: new Uint8Array(wrong) };
}

export async function runControls(cli: string, signal = new AbortController().signal,
  emit: (record: object) => void = record => console.log(JSON.stringify(record))) {
  const dry = cli === "--describe";
  const os = { platform: process.platform, release: release(), arch: process.arch };
  const releases = new Set<string>();
  const builds = new Set<string>();
  let passed = 0;
  for (const [index, label] of labels.entries()) {
    const trace = diagnostics();
    const record = { label, os, trace };
    let stage = "prepare";
    try {
      signal.throwIfAborted();
      const { data, boardBytes } = await prepare(label);
      const { compilation, pcb } = data;
      const project = pcb.evidence.input.project;
      const files = new Map(compilation.files.map(f => [f.name, encode(f.text)]));
      files.set(pcb.name, boardBytes);
      Object.assign(record, { project, generation: pcb.evidence, testBoard: await sha256(boardBytes),
        files: compilation.files.map(f => [f.name, f.evidence.outputHash]) });
      signal.throwIfAborted();
      if (!dry) {
        stage = "inspect";
        const proof = await inspectSynthetic(cli, request(project, 1, index + 1), project, files, { signal, trace });
        stage = "validate";
        Object.assign(record, {
          artifacts: proof.artifacts.map(({ name, generated, args, status }) => ({ name, generated, args, status })),
          ignored: { erc: proof.erc.ignored, drc: proof.drc.ignored },
          findings: proof.drc.findings.map(f => [f.code, f.section, f.items.map(i => i.uuid)]) });
        validate(label, data, proof);
        signal.throwIfAborted();
      }
    } catch {
      emit({ ...record, stage, result: signal.aborted ? "cancelled" : "failed" });
      if (signal.aborted) break;
      continue;
    } finally {
      if (trace.version) releases.add(trace.version);
      if (trace.build) builds.add(trace.build);
    }
    passed++;
    emit({ ...record, result: dry ? "NOT RUN" : "passed" });
  }
  const buildDrift = releases.size > 1 || builds.size > 1;
  const ok = passed === labels.length && !signal.aborted && !buildDrift;
  const summary = buildDrift ? "KiCad release or build drift" : !ok ? "Incomplete native checks" :
    dry ? "Native checks NOT RUN" : "All five native checks completed";
  emit({ summary, ...(buildDrift && { buildDrift }),
    passed: dry ? 0 : passed, expected: labels.length, cancelled: signal.aborted });
  return ok ? 0 : 1;
}

if (import.meta.main) {
  const cli = process.argv[2];
  if (!cli || process.argv.length !== 3) throw Error("Pass --describe or an authorized absolute kicad-cli path.");
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    process.exitCode = await runControls(cli, controller.signal);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
