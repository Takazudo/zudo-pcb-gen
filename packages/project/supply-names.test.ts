import assert from "node:assert/strict";
import test from "node:test";
import { example } from "../board-generator/examples.ts";
import { generateBoard } from "../board-generator/index.ts";
import { readCircuit } from "../circuit/index.ts";
import { objectId, projectId, request, sourceId } from "../contracts/index.ts";
import { importProject } from "../kicad/index.ts";
import { encode, ProjectError } from "./check.ts";
import { changed, named, supplyNames, type Draft, type Input } from "./dogfood-examples.ts";
import { localLabels } from "./compose.ts";
import { compileProject, readProject, readView, toView } from "./index.ts";

const compile = async ({ manifestBytes, resources }: Input) =>
  toView(await compileProject(await readProject(manifestBytes, resources)));
const signed = [...supplyNames, "-12V", "12V", "1", "+123456789", "0123456789", "5V_A"];

// Name the three divider nets directly, without the project layer.
async function generate(names: Record<string, string>) {
  const { circuit, layout, ticket } = example("divider");
  const source = JSON.parse(new TextDecoder().decode(circuit)) as Draft["circuit"];
  for (const net of source.nets) net.name = names[net.id] ?? net.name;
  const result = await generateBoard(ticket, encode(source), layout);
  assert.ok(result.ok, JSON.stringify(names));
  const { compilation, pcb, board, receipt } = result.snapshot.data;
  return { board, compilation, receipt, files: new Map([...compilation.files, pcb].map(f => [f.name, f.text])) };
}

test("supply names survive generated KiCad files and a fresh read", async () => {
  const baseline = await generate({ supply: "VREF" });
  for (const name of signed) {
    const actual = await generate({ supply: name });
    // Only the label text may differ. Identities, bindings and routes stay.
    for (const [file, text] of baseline.files)
      assert.equal(actual.files.get(file), text.replaceAll('"VREF"', `"${name}"`).replaceAll('"/VREF"', `"/${name}"`), file);
    assert.deepEqual(actual.compilation.identities, baseline.compilation.identities);
    const read = await importProject(request(projectId("divider"), 1, 0), "divider",
      new Map([...actual.files].map(([file, text]) => [file, new TextEncoder().encode(text)])));
    assert.ok(read.ok);
    const project = read.snapshot.data;
    assert.equal(project.sheets[0]!.labels.filter(l => l.text === name).length, 2);
    assert.deepEqual(project.board!.footprints.flatMap(f => f.pads).filter(p => p.net === "/" + name)
      .map(p => p.pin).sort(), ["1", "1"]);
    assert.deepEqual(await generate({ supply: name }), actual, "deterministic");
  }
});

test("names that differ only by sign stay separate nets", async () => {
  const { board } = await generate({ supply: "+12V", middle: "-12V", ground: "12V" });
  const pads = board.footprints.flatMap(f => f.pads);
  assert.deepEqual(["/+12V", "/-12V", "/12V"].map(net => pads.filter(p => p.net === net).length), [2, 3, 2]);
});

test("Project 1 and 2 keep the author's spelling and stable IDs", async () => {
  const before = await compile(named("VREF"));
  for (const name of signed) {
    const view = await compile(named(name));
    const at = (v: typeof view) => v.nets.find(n => n.sources.includes("stage:supply"))!;
    assert.deepEqual(at(view), { ...at(before), name });
    assert.equal(view.signals.find(s => s.sources.includes("stage:supply"))!.name, name);
    assert.ok(view.boards[0]!.names.some(n => n.id === at(view).id && n.name === name));
    assert.deepEqual(view.boards[0]!.copper, before.boards[0]!.copper);
    assert.deepEqual(readView(JSON.stringify(view)), view);

    const logical = changed(d => {
      d.manifest.version = 2;
      d.manifest.boards = [];
      delete (d.manifest.blocks as Record<string, unknown>[])[0]!.board;
      d.circuit.version = "2";
      const supply = d.circuit.nets.find(n => n.id === "supply")!;
      supply.name = name;
    });
    const second = await compile(logical);
    assert.equal(second.version, 2);
    assert.equal(second.nets.find(n => n.id === "net:_:stage:supply")!.name, name);
    assert.deepEqual(readView(JSON.stringify(second)), second);
  }
});

test("equal names stay refused within a circuit and are never merged across blocks", async () => {
  await assert.rejects(compile(changed(d => { for (const n of d.circuit.nets.slice(0, 2)) n.name = "+12V"; })),
    (e: ProjectError) => e.diagnostic.code === "circuit.duplicate");

  const view = await compile(changed(d => {
    d.circuit.nets.find(n => n.id === "supply")!.name = "+12V";
    d.circuit.nets.find(n => n.id === "middle")!.name = "N0";
    d.manifest.blocks = [{ id: "a", circuit: "divider", board: "front" },
      { id: "b", circuit: "divider", board: "front", refs: { upper: "R11", lower: "R12", input: "TP11", return: "TP12", tap: "TP13" } }];
    const scoped = (key: "component" | "net", rows: Record<string, unknown>[]) => ["a", "b"].flatMap(block =>
      rows.map(r => ({ ...r, ...(r.id !== undefined && { id: block + "-" + r.id }), [key]: block + ":" + r[key],
        ...Object.fromEntries(["at", "start", "end"].filter(k => r[k]).map(k => {
          const [x, y] = r[k] as [string, string];
          return [k, [x, String(Number(y) + (block === "b" ? 40 : 0))]];
        })) })));
    d.layout.outline = { start: ["100", "60"], end: ["146", "136"] };
    d.layout.placements = scoped("component", d.layout.placements);
    d.layout.segments = scoped("net", d.layout.segments) as Draft["layout"]["segments"];
    d.layout.vias = scoped("net", d.layout.vias) as Draft["layout"]["vias"];
  }));
  assert.deepEqual(view.nets.filter(n => n.name === "+12V").map(n => n.id), ["net:front:a:supply", "net:front:b:supply"]);
  const labels = view.boards[0]!.names.map(n => n.name);
  assert.equal(new Set(labels).size, 6);
  assert.ok(labels.every(l => /^N\d+$/.test(l)), labels.join());

  // A generated label never takes a name that the author already uses.
  const nets = ["+12V", "+12V", "N0", "-12V", "12V"].map((name, i) => ({ ...view.nets[0]!, id: objectId("net:front:a:n" + i), name }));
  assert.deepEqual([...localLabels(nets).values()], ["N1", "N2", "N0", "-12V", "12V"]);
});

test("unsafe and oversized names stay refused by both readers", async () => {
  const view = await compile(named("+12V"));
  const { circuit, ticket } = example("divider");
  for (const name of ["", "+", "-", "++5V", "+-5V", "5V+", "+_A", "_A", "5v", "3.3V", " 5V", "5V ", "5V\n", "5V\u0000",
    '5V"', "5V\\", "5V)", "/5V", "~5V", "${X}", "{slash}", "A[1]", "\uff0b5V", "\u22125V", "12345678901", "+1234567890"]) {
    const source = JSON.parse(new TextDecoder().decode(circuit));
    source.nets[0].name = name;
    const result = await readCircuit(ticket, encode(source), sourceId("circuit.json"));
    assert.ok(!result.ok && result.diagnostics[0].code === "circuit.shape", JSON.stringify(name));
    const forged = JSON.parse(JSON.stringify(view).replaceAll('"+12V"', JSON.stringify(name).replaceAll("$", "$$$$")));
    assert.throws(() => readView(forged), ProjectError, JSON.stringify(name));
  }
});
