import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Output } from "../compiler/index.ts";
import { digest, projectId, request, revision, sourceId } from "../contracts/index.ts";
import { encode } from "../project/check.ts";
import { compose, projectBoard } from "../project/compose.ts";
import { divider, twoBoard } from "../project/examples.ts";
import { compileProject, readProject, type Project, type ProjectSnapshot } from "../project/index.ts";

const hash = (data: string | Uint8Array) => digest(createHash("sha256").update(data).digest("hex"));
const origin = (source: string, hash: ReturnType<typeof digest>, format: string, formatVersion = "1") =>
  ({ source: sourceId(source), hash, format, formatVersion });

// Exact synthetic PCB bytes at 1a7d815. Even the two front designs differ.
const boards = {
  divider: { front: "6642724e2600ba679f7670da0738afc7307ca47066feede43a4fd8e73f9e48d6" },
  stack: {
    core: "2c5edb551c1493f7c40a5839f6953181e44748435fae2a3dd75b910950767daa",
    front: "89652e0d56edc00067df0b310d48e96167ebda9143aebc400b02c278efa74f8e",
  },
};

// Compiler roles and adapter formats for these two recipes only.
function resources(id: string) {
  return [
    [id + ".kicad_sch", "kicad_sch", "20231120"],
    ["Circuit.kicad_sym", "kicad_symbol_lib", "20231120"],
    ["sym-lib-table", "sym_lib_table", "7"],
    [id + ".kicad_pro", "kicad_pro", "implicit"],
    ["fp-lib-table", "fp_lib_table", "7"],
    ["ZudoSynthetic.pretty/R_Wide.kicad_mod", "footprint", "20240108"],
    ["ZudoSynthetic.pretty/TestPad.kicad_mod", "footprint", "20240108"],
  ] as const;
}

function metadata(snapshot: ProjectSnapshot) {
  const file = ({ name, text, evidence }: Output) => ({ name, hash: hash(text), evidence });
  return {
    revision: snapshot.revision, inputs: snapshot.origins,
    designs: snapshot.data.boards.map(({ id, generation: g }) => ({
      id, project: g.compilation.circuit.project, layout: hash(encode(g.layout)),
      files: g.compilation.files.map(file), pcb: file(g.pcb), receipt: g.receipt, previous: g.previousRevision,
    })),
  };
}

async function complete(project: Project, inventory: ReturnType<typeof metadata>) {
  const { revision: current } = project;
  assert.ok(project.boards.length > 0, "expected a physical design");
  assert.deepEqual(inventory.inputs, project.origins);
  assert.deepEqual(inventory.revision, current);
  const expected: Record<string, string> = boards[current.project as keyof typeof boards];
  assert.deepEqual(inventory.designs.map(d => d.id).sort(), Object.keys(expected).sort());
  const composition = compose(project);
  for (const board of project.boards) {
    const { id } = board;
    const design = inventory.designs.find(d => d.id === id)!;
    assert.equal(design.project, id);
    assert.equal(design.previous, null);
    const ticket = request(projectId(id), current.epoch, current.sequence);
    const projection = projectBoard(project, composition, board);
    const layout = hash(encode(projection.layout));
    assert.equal(design.layout, layout);
    const circuit = origin("circuit.json", hash(projection.circuit), "circuit-json");
    const compiled = await revision(ticket, [circuit]);
    const origins = [circuit];
    // Exact one-to-one names per design exclude aliases, duplicate roles and extras.
    assert.deepEqual(design.files.map(f => f.name).sort(), resources(id).map(([name]) => name).sort());
    for (const [name, format, version] of resources(id)) {
      const file = design.files.find(f => f.name === name)!;
      assert.deepEqual(file.evidence, {
        input: compiled, outputHash: file.hash, producer: "zudo-pcb-gen", version: "1.1.0",
        optionsHash: hash(encode({ format: "20231120", paper: "A4", columns: 4 })),
        mediaType: format === "kicad_pro" ? "application/json" : "text/plain;charset=utf-8",
      });
      origins.push(origin("file:" + hash(name), file.hash, format, version));
    }
    origins.push(origin("selection", hash(id), "root"), origin("layout", layout, "board-layout"));
    const generated = await revision(ticket, origins);
    assert.notEqual(generated.manifest, compiled.manifest);
    assert.ok(design.pcb && design.receipt, "missing PCB or receipt");
    assert.equal(design.pcb.name, id + ".kicad_pcb");
    assert.equal(design.pcb.hash, expected[id]);
    assert.deepEqual(design.pcb.evidence, {
      input: generated, outputHash: design.pcb.hash, optionsHash: layout,
      producer: "zudo-board-generator", version: "1.0.0", mediaType: "text/plain;charset=utf-8",
    });
    assert.deepEqual(design.receipt, { revision: generated, origins, outputHash: design.pcb.hash });
  }
}

for (const [product, recipe] of [["divider", divider], ["stack", twoBoard]] as const) {
  test(product + " binds private outputs to author, projected circuit and layout inputs", async () => {
    const { manifestBytes, resources } = recipe();
    const ticket = request(projectId(product), 3, 7);
    const project = await readProject(manifestBytes, resources, ticket);
    const inputs = [origin("manifest", hash(manifestBytes), "zpg"),
      origin("circuit:divider", hash(resources.get("circuits/divider.json")!), "circuit-json"),
      ...Object.keys(boards[product]).map(id =>
        origin("board:" + id, hash(resources.get("boards/" + id + "/board.json")!), "board-layout"))];
    if (product === "stack") inputs.push(origin("assembly", hash(resources.get("assembly.json")!), "assembly"));
    assert.deepEqual(project.origins, inputs);
    assert.deepEqual(project.revision, await revision(ticket, inputs));
    const inventory = metadata(await compileProject(project));
    await complete(project, inventory);
    const fresh = await readProject(manifestBytes, resources, ticket);
    assert.equal(JSON.stringify(metadata(await compileProject(fresh))), JSON.stringify(inventory));
  });
}

test("reject omissions, aliases, stale evidence and mixed designs", async () => {
  const { manifestBytes, resources } = twoBoard();
  const project = await readProject(manifestBytes, resources);
  const inventory = metadata(await compileProject(project));
  await complete(project, inventory);
  const [front, core] = inventory.designs;
  assert.ok(core && front);
  const reject = async (patch: Partial<typeof core>) =>
    assert.rejects(complete(project, { ...inventory, designs: [front, { ...core, ...patch }] }), assert.AssertionError);
  for (const file of core.files) await reject({ files: core.files.filter(f => f !== file) });
  for (const field of ["pcb", "receipt"] as const) {
    const copy = structuredClone(inventory);
    Reflect.deleteProperty(copy.designs[0]!, field);
    await assert.rejects(complete(project, copy), /missing PCB or receipt/);
  }
  const first = core.files[0]!;
  for (const name of [first.name, "./" + first.name, first.name.toUpperCase(), "other.kicad_sch"])
    await reject({ files: [...core.files, { ...first, name }] });
  await reject({ files: [{ ...first, hash: hash("changed") }, ...core.files.slice(1)] });
  await reject({ layout: front.layout });
  await reject({ pcb: front.pcb });
  await reject({ receipt: front.receipt });
  await reject({ receipt: { ...core.receipt, outputHash: hash("changed") } });
  await reject({ receipt: { ...core.receipt, revision: { ...core.receipt.revision, sequence: 9 } } });
  await reject({ receipt: { ...core.receipt, origins: core.receipt.origins.slice(1) } });
  await reject({ pcb: { ...core.pcb, evidence: { ...core.pcb.evidence, input: first.evidence.input } } });
  await assert.rejects(complete(project, { ...inventory, inputs: inventory.inputs.slice(1) }), assert.AssertionError);
});

test("logical-only work has no complete board inventory", async () => {
  const { manifestBytes, resources } = divider();
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  delete manifest.blocks[0].board;
  manifest.boards = [];
  manifest.version = 2;
  const key = "circuits/divider.json";
  const circuit = JSON.parse(new TextDecoder().decode(resources.get(key)));
  circuit.version = "2";
  resources.set(key, encode(circuit));
  const project = await readProject(encode(manifest), resources);
  const snapshot = await compileProject(project);
  assert.equal(snapshot.data.boards.length, 0);
  assert.equal(snapshot.data.logicalOnly?.length, 1);
  assert.ok(snapshot.data.view.diagnostics.some(d => d.category === "assignment"));
  await assert.rejects(complete(project, metadata(snapshot)), /expected a physical design/);
});
