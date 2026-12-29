import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { projectId, request, sourceId } from "../contracts/index.ts";
import { compileCircuit } from "../compiler/index.ts";
import { circuitSchemaV2, readCircuit, readProjectCircuit } from "./index.ts";

const source = readFileSync(new URL("fixtures/divider.json", import.meta.url), "utf8");
const ticket = request(projectId("divider"), 0, 0);
const read = (text: string) => readProjectCircuit(ticket, Buffer.from(text), sourceId("circuit:divider"));

function partial() {
  const d = JSON.parse(source);
  d.version = "2";
  d.components.splice(2, 1);
  d.nets[0].terminals.shift();
  d.nets[0].status = "unresolved";
  return d;
}

test("only the project reader accepts logical Circuit 2 and retains real pins", async () => {
  const text = JSON.stringify(partial());
  const result = await read(text);
  assert(result.ok);
  const d = result.snapshot.data;
  assert.equal(d.version, "2");
  assert.equal(result.snapshot.origins[0]!.formatVersion, "2");
  assert.deepEqual(d.nets.find(n => n.id === "supply"), partial().nets[0]);
  assert.equal(d.connections.length, 6);
  assert.deepEqual(d.connections.filter(t => t.net === "supply").map(t => t.id), ["pin:upper:res:a"]);
  assert(Object.isFrozen(circuitSchemaV2.properties.nets.items.oneOf));
  for (const result of [await readCircuit(ticket, Buffer.from(text)), await compileCircuit(ticket, Buffer.from(text))]) {
    assert(!result.ok);
    assert.equal(result.diagnostics[0].code, "circuit.version");
  }
});

test("a marker cannot hide a malformed net or change pin coverage", async () => {
  const d = partial();
  const single = d.nets[0];
  const peer = d.nets[1].terminals[0];
  for (const [change, code] of [
    [{ status: undefined }, "shape"], [{ status: "complete" }, "unsupported"],
    [{ fake: true }, "unsupported"], [{ terminals: [] }, "shape"],
    [{ terminals: [...single.terminals, peer] }, "shape"],
    [{ terminals: [peer] }, "multiple"],
    [{ terminals: [{ component: "ghost", pin: "a" }] }, "reference"],
    [{ terminals: [{ component: "upper", pin: "unknown" }] }, "reference"],
  ] as const) {
    const result = await read(JSON.stringify({ ...d, nets: [{ ...single, ...change }, ...d.nets.slice(1)] }));
    assert(!result.ok);
    assert.equal(result.diagnostics[0].code, "circuit." + code);
  }
  const duplicate = await read(JSON.stringify(d).replace('"status":', '"sta\\u0074us":"unresolved","status":'));
  assert(!duplicate.ok);
  assert.equal(duplicate.diagnostics[0].code, "circuit.duplicate-key");
  d.nets[1].terminals.pop();
  const missing = await read(JSON.stringify(d));
  assert(!missing.ok);
  assert.equal(missing.diagnostics[0].code, "circuit.open");
});
