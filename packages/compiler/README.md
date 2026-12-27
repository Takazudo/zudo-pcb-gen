# Compile a synthetic circuit

From the checkout root on Node 24, export the divider into a new scratch
directory. Replace both the project name and fixture with `parallel` to
exercise a different topology. The compiler itself has no filesystem access.

```sh
node --input-type=module <<'JS'
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request, projectId } from "./packages/contracts/index.ts";
import { compileCircuit } from "./packages/compiler/index.ts";

const project = "divider";
const bytes = readFileSync("packages/circuit/fixtures/" + project + ".json");
const result = await compileCircuit(request(projectId(project), 1, 0), bytes);
if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
const destination = mkdtempSync(join(tmpdir(), "circuit-"));
for (const { name, text, evidence } of result.snapshot.data.files) {
  writeFileSync(join(destination, name), text, { flag: "wx" });
  console.log(name, evidence.outputHash);
}
console.log(destination);
JS
```

## Output

The browser-compatible entry point validates [v1 author bytes](../circuit/README.md)
before emitting a KiCad schematic, its embedded and local symbol definitions
and a project symbol library table. All three files belong together in a
fresh directory. The schematic uses the
[KiCad S-expression format](https://dev-docs.kicad.org/en/file-formats/sexpr-schematic/)
with version 20231120. The compiler arranges up to 32 components in a
four-column grid on A4. Each wire stub connects a pin to a local label.
Repeated labels connect across the sheet. A native XML netlist can qualify
the local names with a leading slash.

The snapshot includes the normalized circuit, native UUID mapping and
per-file input revision, options and output hashes. UUIDs depend on project,
entity kind and stable IDs. The sheet has one UUID, each component has one
instance UUID, and each terminal has pin, wire and label UUIDs. Nets retain
their logical IDs. A label belongs to the terminal it annotates. Declaration
order and whitespace change the input hash while preserving emitted bytes.
Adding an earlier ID may shift the grid. This is a fresh export without any
attempt to preserve hand edits to previous native files.

## Evidence and limits

Run `node --test packages/circuit/index.test.ts packages/compiler/index.test.ts`
for fast checks. The test reader reconstructs pin contacts from emitted
geometry, compares them with hand-written expectations and breaks a wire to
check that the test detects it. It covers this compiler's subset only.

Independent KiCad acceptance requires a compatible isolated CLI, fresh
schematic ERC and XML netlist export. Compare every reference, value,
footprint and terminal with the source and inspect ignored checks. Follow
the [native protocol](../../docs/parity.md). Footprint library resolution,
physical pad verification, hierarchical sheets, PCB layout, manufacturing
and native sign-off remain outside this compiler.
