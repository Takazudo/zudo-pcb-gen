# Give an agent a bounded change

> In a scratch copy of the divider, change only the value of upper to
> 33k. Preserve all IDs, assignments and layout. Report changed outputs,
> diagnostic codes and the result of reducing the tap limit to two.
> Leave the accepted tree untouched.

From the checkout root run this in-memory exercise on Node 24.

```sh
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { example } from "./packages/board-generator/examples.ts";
import { compileCircuit } from "./packages/compiler/index.ts";
const { ticket, circuit } = example("divider");
const before = await compileCircuit(ticket, circuit);
assert.ok(before.ok);
const draft = JSON.parse(circuit.toString());
draft.components.find(c => c.id === "upper").value = "33k";
const compile = () => compileCircuit(ticket, Buffer.from(JSON.stringify(draft)));
const after = await compile();
assert.ok(after.ok);
const original = new Map(before.snapshot.data.files.map(f => [f.name, f.text]));
const changed = after.snapshot.data.files.filter(f => original.get(f.name) !== f.text);
assert.deepEqual(changed.map(f => f.name), ["divider.kicad_sch"]);
assert.ok(changed[0].text.includes('"33k"'));
draft.constraints.find(c => c.id === "tap-limit").maxPins = 2;
const invalid = await compile();
assert.equal(invalid.ok, false);
assert.ok(invalid.diagnostics.some(d => d.code === "circuit.max-pins"));
console.log(changed[0].name, after.diagnostics, invalid.diagnostics);
JS
```

Each compile is an isolated preview. The limit fails because OUT still
has three terminals. Reject that revision. Keep the accepted source and
generated files until the replacement passes review. In a live session
issue a new request for every edit and discard late results.

For board changes review the circuit, layout and receipt together.
Record the base commit, source hashes, intended delta, warnings, actual
checks and gaps. Add a failing control for each new assertion. Update the
guide and rebuild it alongside the change. Keep raw projects and captures
out of public examples. For real component research follow the generated
host's `circuit/WORKFLOW.md` and establish exact part identity and
source evidence before populating any record.
