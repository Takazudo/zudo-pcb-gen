import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { example } from "../../packages/board-generator/examples.ts";
import { generateBoard } from "../../packages/board-generator/index.ts";
import { importProject } from "../../packages/kicad/index.ts";
import { inspectCopper } from "../../packages/connectivity/index.ts";

// Expectations from the two circuit diagrams, independent of the emitted PCB.
const expected = {
  divider: { "/IN": ["R1.1", "TP1.1"], "/OUT": ["R1.2", "R2.1", "TP3.1"], "/GND": ["R2.2", "TP2.1"] },
  parallel: { "/SIGNAL": ["C4.1", "R8.2"], "/RETURN": ["C4.2", "R8.1"] },
};
const terminal = pad => pad.ref + "." + pad.pin;

export async function verifyExamples(destination) {
  const results = [];
  for (const [name, assignments] of Object.entries(expected)) {
    const { ticket, circuit, layout } = example(name);
    const generated = await generateBoard(ticket, circuit, layout);
    assert.ok(generated.ok, JSON.stringify(generated.diagnostics));
    const { compilation, pcb } = generated.snapshot.data;
    const files = [...compilation.files, pcb];
    const bytes = new Map(files.map(file => [file.name, Buffer.from(file.text)]));
    assert.equal(bytes.size, 8);
    const imported = await importProject(ticket, name, bytes);
    assert.ok(imported.ok, JSON.stringify(imported.diagnostics));
    const { board, documents } = imported.snapshot.data;
    const graph = inspectCopper(board, imported.diagnostics, documents.get(pcb.name));
    assert.equal(graph.limited.size, 0);
    assert.equal(graph.nets.size, Object.keys(assignments).length);
    for (const [net, pins] of Object.entries(assignments)) {
      const view = graph.nets.get(net);
      assert.deepEqual(view.pads.map(terminal).sort(), pins, net);
      assert.equal(view.groups.length, 1, net);
      results.push([name, net, pins.join(", "), view.groups.length]);
    }
    if (name === "divider") {
      const out = graph.nets.get("/OUT");
      const id = pin => out.pads.find(p => terminal(p) === pin).id;
      const endpoints = [id("R1.2"), id("TP3.1")];
      const vias = out.path(...endpoints).items.filter(item => item.kind === "via");
      assert.equal(vias.length, 2);
      const cut = out.simulate([vias[0].id]);
      assert.equal(cut.groups.length, 2);
      assert.equal(cut.path(...endpoints), undefined);
      assert.deepEqual(cut.simulate([]).path(...endpoints), out.path(...endpoints));
    }
    const codes = [...generated.diagnostics, ...imported.diagnostics].map(d => d.code);
    console.log(name, codes, graph.warnings);
    if (destination) {
      for (const [file, data] of bytes) {
        const path = join(destination, name, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, data, { flag: "wx" });
      }
    }
  }
  return results;
}

if (import.meta.main) {
  const destination = mkdtempSync(join(tmpdir(), "pcb-examples-"));
  console.table(await verifyExamples(destination));
  console.log("Via removal and restoration passed. Example trees in", destination);
}
