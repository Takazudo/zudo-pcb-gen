import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { projectId, request, sourceId } from "../contracts/index.ts";
import { circuitSchema, readCircuit, type Circuit } from "./index.ts";

const bytes = readFileSync(new URL("fixtures/divider.json", import.meta.url));
const ticket = request(projectId("divider"), 2, 3);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function rejects(input: Uint8Array | string, code: string, where?: string) {
  const result = await readCircuit(ticket, typeof input === "string" ? Buffer.from(input) : input);
  assert.equal(result.ok, false, code);
  assert.ok(!("snapshot" in result));
  assert.deepEqual(result.request, ticket);
  const [diagnostic] = result.diagnostics;
  assert.equal(diagnostic.code, "circuit." + code, diagnostic.message);
  assert.equal(diagnostic.severity, "error");
  assert.ok(diagnostic.remedy);
  if (where) assert.ok(diagnostic.message.includes(where), diagnostic.message);
}

test("owns exact inputs across an await and exposes stable terminal IDs", async () => {
  const copy = Buffer.from(bytes);
  const pending = readCircuit(ticket, copy, sourceId("example.json"));
  copy.fill(0);
  const result = await pending;
  assert.ok(result.ok);
  assert.deepEqual(result.snapshot.origins, [{
    hash: sha(bytes), format: "circuit-json", formatVersion: "1", source: "example.json",
  }]);
  const logical = result.snapshot.data;
  assert.equal(logical.connections.length, 7);
  assert.deepEqual(logical.connections.find(p => p.id === "pin:upper:res:b"), {
    id: "pin:upper:res:b", component: "upper", pin: "b", number: "2", net: "middle",
  });
  assert.deepEqual(logical.constraints, [{ id: "tap-limit", net: "middle", maxPins: 3 }]);
  assert.equal(circuitSchema.additionalProperties, false);
  assert.ok(JSON.stringify(circuitSchema).includes("maxPins"));
});

test("raw JSON rejects silent member overwrite, precision loss and malformed bytes", async () => {
  await rejects(Buffer.from([0xff]), "json");
  await rejects("{", "json");
  await rejects(new Uint8Array(262145), "size");
  await rejects("null", "shape");
  await rejects('{"version":"2","future":{}}', "version");
  const reserved = await readCircuit(request(projectId("aux"), 0, 0), Buffer.from(bytes.toString().replace('"divider"', '"aux"')));
  assert.equal(reserved.ok, false);
  assert.equal(reserved.diagnostics[0].code, "circuit.filename");
  await rejects('{"version":"1","ver\\u0073ion":"1"}', "duplicate-key");
  await rejects(bytes.toString().replace('"tip"', '"tip","id":"other"'), "duplicate-key");
  await rejects(bytes.toString().replace('"maxPins":3', '"maxPins":3.00000000000000001'), "number");
  await rejects(bytes.toString().replace('"maxPins":3', '"maxPins":3e0'), "number");
  await rejects('{"__proto__":{}}', "unsupported");
});

type Editable<T> = T extends string ? string : { -readonly [P in keyof T]: Editable<T[P]> };
type Edit = (d: Editable<Circuit>) => void;
const cases: [string, string, Edit][] = [
  ["version", "$.version", d => d.version = "2"],
  ["project", "$.project", d => d.project = "unrelated"],
  ["unsupported", "$.symbols[0].kind", d => d.symbols[0]!.kind = "opamp"],
  ["unsupported", "$.symbols[0].pins[0].type", d => d.symbols[0]!.pins[0]!.type = "output"],
  ["unsupported", "$.components[0]", d => Object.assign(d.components[0]!, { rotation: 0 })],
  ["shape", "$.components[0].value", d => d.components[0]!.value = '") (symbol "'],
  ["shape", "$.footprints[0].libraryId", d => d.footprints[0]!.libraryId = "Lib:../abc"],
  ["shape", "$.nets[0].name", d => d.nets[0]!.name = "A[0..1]"],
  ["shape", "$.nets[0].terminals", d => d.nets[0]!.terminals.pop()],
  ["missing", "$.nets[0]", d => Reflect.deleteProperty(d.nets[0]!, "id")],
  ["duplicate", "$.components[0].id", d => d.components[0]!.id = "res"],
  ["duplicate", "$.components[1].ref", d => d.components[1]!.ref = "R1"],
  ["duplicate", "$.nets[1].name", d => d.nets[1]!.name = "IN"],
  ["duplicate", "$.symbols[0].pins[1].id", d => d.symbols[0]!.pins[1]!.id = "a"],
  ["duplicate", "$.footprints[1].libraryId", d => d.footprints[1]!.libraryId = d.footprints[0]!.libraryId.toLowerCase()],
  ["prefix", "$.components[0].ref", d => d.components[0]!.ref = "C8"],
  ["pins", "$.symbols[0].pins", d => d.symbols[0]!.pins[1]!.number = "1"],
  ["pads", "$.footprints[0].pads", d => d.footprints[0]!.pads = ["1", "1"]],
  ["mapping", "$.components[1].footprint", d => d.components[1]!.footprint = "probe"],
  ["reference", "$.components[0].symbol", d => d.components[0]!.symbol = "missing"],
  ["reference", "$.components[0].footprint", d => d.components[0]!.footprint = "missing"],
  ["reference", "$.nets[1].terminals[1].pin", d => d.nets[1]!.terminals[1]!.pin = "tip"],
  ["reference", "$.nets[2].terminals[0].component", d => d.nets[2]!.terminals[0]!.component = "missing"],
  ["multiple", "$.nets[1].terminals[0]", d => d.nets[1]!.terminals[0]!.pin = "a"],
  ["open", "$.components[4]", d => d.nets[1]!.terminals.pop()],
  ["shunt", "$.components[0]", d => d.nets[0]!.terminals.push(d.nets[1]!.terminals.shift()!)],
  ["reference", "$.constraints[0].net", d => d.constraints[0]!.net = "missing"],
  ["max-pins", "$.constraints[0]", d => d.constraints[0]!.maxPins = 2],
  ["duplicate", "$.constraints[1].net", d => d.constraints.push({ id: "other", net: "middle", maxPins: 4 })],
];
for (const [code, path, edit] of cases) {
  test(`reject ${code} at ${path}`, async () => {
    const d = JSON.parse(bytes.toString());
    edit(d);
    await rejects(JSON.stringify(d), code, path);
  });
}
