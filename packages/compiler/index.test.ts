import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { circuitSchema } from "../circuit/index.ts";
import { projectId, request } from "../contracts/index.ts";
import { compileCircuit } from "./index.ts";

const fixture = (name: string) => readFileSync(new URL("../circuit/fixtures/" + name + ".json", import.meta.url));
const ticket = (name: string) => request(projectId(name), 1, 2);
async function compile(name: string, bytes = fixture(name)) {
  const result = await compileCircuit(ticket(name), bytes);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  return result.snapshot;
}

test("consumers cannot make component values optional through the exported schema", async () => {
  const component = circuitSchema.properties.components.items;
  assert.throws(() => Array.prototype.pop.call(component.required), TypeError);
  assert.equal(Reflect.set(component, "required", []), false);
  assert.equal(Reflect.set(component.properties.value, "pattern", ".*"), false);

  const input = JSON.parse(fixture("divider").toString());
  delete input.components[0].value;
  const result = await compileCircuit(ticket("divider"), Buffer.from(JSON.stringify(input)));
  assert.equal(result.ok, false);
  assert.ok(!("snapshot" in result));
  assert.equal(result.diagnostics[0].code, "circuit.missing");
  assert.match(result.diagnostics[0].message, /components\[0\].*Missing value/);
});

// Test-only reader for the emitted subset. Recover contacts from geometry,
// without importing the layout, model, ID generator or compiler's pin map.
type Expr = (string | Expr)[];
function parse(text: string): Expr {
  const tokens = text.match(/"[^"]*"|[()]|[^()"\s]+/g)!;
  let i = 0;
  function read(): Expr {
    const expr: Expr = [];
    assert.equal(tokens[i++], "(");
    while (tokens[i] !== ")") {
      const token = tokens[i]!;
      assert.ok(token);
      if (token === "(") expr.push(read());
      else {
        expr.push(token.startsWith('"') ? JSON.parse(token) : token);
        i++;
      }
    }
    i++;
    return expr;
  }
  const root = read();
  assert.equal(i, tokens.length);
  return root;
}
function children(node: Expr, key: string) {
  return node.filter((item): item is Expr => Array.isArray(item) && item[0] === key);
}
function one(node: Expr, key: string) {
  const found = children(node, key);
  assert.equal(found.length, 1, key);
  return found[0]!;
}
function coords(point: Expr) {
  return [Math.round(Number(point[1]) * 1000), Math.round(Number(point[2]) * 1000)] as const;
}

function recover(text: string) {
  const sheet = parse(text);
  assert.equal(sheet[0], "kicad_sch");
  assert.equal(one(sheet, "version")[1], "20231120");
  const defs = children(one(sheet, "lib_symbols"), "symbol");
  const labels = new Map<string, string>();
  const stubs = new Map<string, string>();
  const terminals: string[] = [];
  for (const label of children(sheet, "label")) {
    const point = coords(one(label, "at")).join();
    assert.ok(!labels.has(point));
    labels.set(point, String(label[1]));
  }
  for (const wire of children(sheet, "wire")) {
    const ends = children(one(wire, "pts"), "xy").map(end => coords(end).join());
    assert.equal(ends.length, 2);
    const pin = ends.filter(key => !labels.has(key));
    assert.equal(pin.length, 1, "wire needs one label");
    const terminal = pin[0]!;
    assert.ok(!stubs.has(terminal));
    const label = ends.find(key => labels.has(key))!;
    stubs.set(terminal, labels.get(label)!);
    labels.delete(label);
  }
  assert.equal(labels.size, 0);
  for (const part of children(sheet, "symbol")) {
    const ref = children(part, "property").find(p => p[1] === "Reference")![2];
    const path = one(one(one(part, "instances"), "project"), "path");
    assert.equal(path[1], "/" + one(sheet, "uuid")[1]);
    assert.equal(one(path, "reference")[1], ref);
    const def = defs.find(item => item[1] === one(part, "lib_id")[1])!;
    const pins = children(def, "symbol").flatMap(unit => children(unit, "pin"));
    const [x, y] = coords(one(part, "at"));
    assert.equal(one(part, "at")[3], "0");
    assert.equal(children(part, "pin").length, pins.length);
    for (const pin of pins) {
      const [dx, dy] = coords(one(pin, "at"));
      const absolute = [x + dx, y - dy].join();
      const net = stubs.get(absolute);
      assert.ok(net, "unwired pin at " + absolute);
      const number = one(pin, "number")[1];
      assert.ok(children(part, "pin").some(instance => instance[1] === number));
      terminals.push(`${ref}.${number}=${net}`);
      stubs.delete(absolute);
    }
  }
  assert.equal(stubs.size, 0);
  return terminals.sort();
}

const localFootprints = {
  divider: { chip: "R_Wide", probe: "TestPad" },
  parallel: { "c-chip": "C_Narrow", "r-chip": "R_Narrow" },
};
const standardFootprints = {
  divider: { chip: "Resistor_SMD:R_0805_2012Metric", probe: "TestPoint:TestPoint_Pad_D1.0mm" },
  parallel: { "c-chip": "Capacitor_SMD:C_0603_1608Metric", "r-chip": "Resistor_SMD:R_0603_1608Metric" },
};

for (const name of ["divider", "parallel"] as const) {
  test(name + " project resolves every local footprint to a module with matching numbered pads", async () => {
    const result = await compileCircuit(ticket(name), fixture(name));
    assert.ok(result.ok);
    assert.deepEqual(result.diagnostics, []);
    const { files, circuit } = result.snapshot.data;
    const contents = new Map(files.map(file => [file.name, file.text]));
    const members = Object.values(localFootprints[name]);
    assert.deepEqual(files.map(f => f.name), [
      name + ".kicad_sch", "Circuit.kicad_sym", "sym-lib-table", name + ".kicad_pro", "fp-lib-table",
      ...members.map(member => "ZudoSynthetic.pretty/" + member + ".kicad_mod"),
    ]);
    assert.deepEqual(JSON.parse(contents.get(name + ".kicad_pro")!), {});
    const table = parse(contents.get("fp-lib-table")!);
    assert.equal(table[0], "fp_lib_table");
    assert.equal(one(table, "version")[1], "7");
    const lib = one(table, "lib");
    assert.equal(one(lib, "name")[1], "ZudoSynthetic");
    assert.equal(one(lib, "type")[1], "KiCad");
    assert.equal(one(lib, "uri")[1], "${KIPRJMOD}/ZudoSynthetic.pretty");
    assert.deepEqual(Object.fromEntries(circuit.footprints.map(fp => [fp.id, fp.libraryId])),
      Object.fromEntries(Object.entries(localFootprints[name]).map(([id, member]) => [id, "ZudoSynthetic:" + member])));
    const parts = children(parse(contents.get(name + ".kicad_sch")!), "symbol");
    for (const part of parts) {
      const properties = new Map(children(part, "property").map(p => [p[1], p[2]]));
      const target = circuit.components.find(c => c.ref === properties.get("Reference"))!;
      const fp = circuit.footprints.find(f => f.id === target.footprint)!;
      assert.equal(properties.get("Footprint"), fp.libraryId);
      const member = fp.libraryId.split(":")[1];
      const mod = parse(contents.get("ZudoSynthetic.pretty/" + member + ".kicad_mod")!);
      assert.equal(mod[0], "footprint");
      assert.equal(mod[1], member);
      assert.equal(one(mod, "version")[1], "20240108");
      assert.deepEqual(children(mod, "pad").map(p => p[1]), fp.pads);
      assert.deepEqual(children(part, "pin").map(p => p[1]).sort(), fp.pads);
    }
  });

  test(name + " retains declared standard library IDs and warns that external members are unverified", async () => {
    const local = await compile(name);
    const d = JSON.parse(fixture(name).toString());
    const standard = new Map(Object.entries(standardFootprints[name]));
    for (const fp of d.footprints) fp.libraryId = standard.get(fp.id);
    const result = await compileCircuit(ticket(name), Buffer.from(JSON.stringify(d)));
    assert.ok(result.ok);
    const { files, identities } = result.snapshot.data;
    assert.deepEqual(identities, local.data.identities);
    assert.equal(files.length, 5);
    const table = parse(files.find(f => f.name === "fp-lib-table")!.text);
    assert.equal(result.diagnostics.length, 2);
    for (const libraryId of standard.values()) {
      const nick = libraryId.split(":")[0]!;
      const lib = children(table, "lib").find(lib => one(lib, "name")[1] === nick)!;
      assert.equal(one(lib, "uri")[1], "${KICAD10_FOOTPRINT_DIR}/" + nick + ".pretty");
      assert.ok(files[0]!.text.includes('(property "Footprint" "' + libraryId + '"'));
      assert.ok(result.diagnostics.some(d => d.code === "compiler.external-footprint" &&
        d.severity === "warning" && d.message.includes(libraryId) && d.remedy));
    }
  });
}

for (const invalid of [
  "Other:R_Narrow", "ZudoSynthetic:Missing", "Resistor_SMD:Unknown",
  "ZudoSynthetic:TestPad", "Capacitor_SMD:C_0603_1608Metric",
]) {
  test("reject unsupported footprint mapping " + invalid + " without emitting files", async () => {
    const d = JSON.parse(fixture("parallel").toString());
    d.footprints[0].libraryId = invalid;
    const result = await compileCircuit(ticket("parallel"), Buffer.from(JSON.stringify(d)));
    assert.equal(result.ok, false);
    assert.ok(!("snapshot" in result));
    const [diagnostic] = result.diagnostics;
    assert.equal(diagnostic.code, "compiler.footprint");
    assert.equal(diagnostic.severity, "error");
    assert.ok(diagnostic.message.includes(invalid));
    assert.ok(diagnostic.remedy);
  });
}

const expectations = {
  divider: ["R1.1=IN", "R1.2=OUT", "R2.1=OUT", "R2.2=GND", "TP1.1=IN", "TP2.1=GND", "TP3.1=OUT"],
  parallel: ["C4.1=SIGNAL", "C4.2=RETURN", "R8.1=RETURN", "R8.2=SIGNAL"],
};

for (const [name, expected] of Object.entries(expectations)) {
  test(name + " schematic reconstructs independent pin expectations and records all output hashes", async () => {
    const { data, revision } = await compile(name);
    assert.equal(data.files.length, 7);
    for (const { text, evidence } of data.files) {
      assert.deepEqual(evidence.input, revision);
      assert.equal(evidence.outputHash, createHash("sha256").update(text).digest("hex"));
    }
    const sheet = data.files[0]!.text;
    assert.deepEqual(recover(sheet), expected);
    const library = children(parse(data.files[1]!.text), "symbol");
    assert.deepEqual(library.map(([type, id, ...body]) => [type, "Circuit:" + id, ...body]),
      children(one(parse(sheet), "lib_symbols"), "symbol"));
    assert.equal(one(one(parse(data.files[2]!.text), "lib"), "uri")[1], "${KIPRJMOD}/Circuit.kicad_sym");
    const uuids = Array.from(sheet.matchAll(/\(uuid "([a-f0-9-]+)"\)/g), match => match[1]!);
    assert.equal(new Set(uuids).size, uuids.length);
    assert.deepEqual(uuids.sort(), data.identities.map(row => row.uuid).sort());
    const broken = sheet.replace(/\(wire \(pts \(xy [^ ]+ /, "(wire (pts (xy 0 ");
    assert.throws(() => recover(broken), /unwired pin/);
  });
}

test("change order and whitespace without changing logical data or emitted bytes", async () => {
  const original = await compile("divider");
  const d = JSON.parse(fixture("divider").toString());
  for (const list of [d.symbols[0].pins, d.footprints[0].pads, d.symbols, d.footprints, d.components, d.nets, ...d.nets.map((n: {terminals: unknown[]}) => n.terminals)]) {
    list.reverse();
  }
  const reordered = Object.fromEntries(Object.entries(d).reverse());
  const changed = await compile("divider", Buffer.from(JSON.stringify(reordered)));
  assert.notEqual(original.revision.manifest, changed.revision.manifest);
  assert.deepEqual(original.data.circuit, changed.data.circuit);
  assert.deepEqual(original.data.files.map(f => f.text), changed.data.files.map(f => f.text));
});

test("renaming and changing values preserves identities while rewiring changes pin membership", async () => {
  const before = await compile("parallel");
  const d = JSON.parse(fixture("parallel").toString());
  d.components[0].ref = "R99";
  d.components[0].value = "4.7k";
  d.footprints[0].libraryId = "Resistor_SMD:R_0603_1608Metric";
  d.nets[0].name = "A";
  d.nets[0].terminals[0].pin = "start";
  d.nets[1].terminals[0].pin = "end";
  const after = await compile("parallel", Buffer.from(JSON.stringify(d)));
  assert.deepEqual(after.data.identities, before.data.identities);
  const sheet = after.data.files[0]!.text;
  assert.match(sheet, /\(property "Value" "4.7k"/);
  assert.match(sheet, /\(property "Footprint" "Resistor_SMD:R_0603_1608Metric"/);
  assert.deepEqual(after.data.files.filter(f => f.name.endsWith(".kicad_mod")).map(f => f.name),
    ["ZudoSynthetic.pretty/C_Narrow.kicad_mod"]);
  const libraries = children(parse(after.data.files.find(f => f.name === "fp-lib-table")!.text), "lib");
  assert.deepEqual(libraries.map(lib => one(lib, "name")[1]), ["ZudoSynthetic", "Resistor_SMD"]);
  assert.deepEqual(recover(sheet), ["C4.1=A", "C4.2=RETURN", "R99.1=A", "R99.2=RETURN"]);
});

test("full sheet retains unique contacts and refuses overflow without output", async () => {
  const d = JSON.parse(fixture("parallel").toString());
  for (let n = 1; n <= 30; n++) {
    const component = "r-" + n;
    d.components.push({ ...d.components[0], id: component, ref: "R" + (100 + n) });
    d.nets[0].terminals.push({ component, pin: "start" });
    d.nets[1].terminals.push({ component, pin: "end" });
  }
  const full = await compile("parallel", Buffer.from(JSON.stringify(d)));
  assert.equal(recover(full.data.files[0]!.text).length, 64);
  d.components.push({ ...d.components[0], id: "extra", ref: "R999" });
  const failure = await compileCircuit(ticket("parallel"), Buffer.from(JSON.stringify(d)));
  assert.equal(failure.ok, false);
  assert.ok(!("snapshot" in failure));
  assert.equal(failure.diagnostics[0].code, "circuit.shape");
});
