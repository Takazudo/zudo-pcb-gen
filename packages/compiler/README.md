# Compile a synthetic circuit

From the checkout root on Node 24, export the divider into a new scratch
directory. Change `project` to `parallel` to exercise a different topology.
The compiler itself has no filesystem access.

```sh
node --input-type=module <<'JS'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { request, projectId } from "./packages/contracts/index.ts";
import { compileCircuit } from "./packages/compiler/index.ts";

const project = "divider";
const bytes = readFileSync("packages/circuit/fixtures/" + project + ".json");
const result = await compileCircuit(request(projectId(project), 1, 0), bytes);
if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
for (const diagnostic of result.diagnostics) console.warn(diagnostic);
const destination = mkdtempSync(join(tmpdir(), "circuit-"));
for (const { name, text, evidence } of result.snapshot.data.files) {
  const path = join(destination, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: "wx" });
  console.log(name, evidence.outputHash);
}
console.log(destination);
JS
```

## Output

The browser-compatible entry point validates [v1 author bytes](../circuit/README.md).
Keep every output together in a fresh directory and preserve relative paths.
Each bundled example generates seven files.

- `<project>.kicad_sch` and matching `<project>.kicad_pro`. The empty JSON
  object establishes the project context with default rules and no exclusions.
- `Circuit.kicad_sym` and `sym-lib-table` for project-local symbols.
- `fp-lib-table` and two `ZudoSynthetic.pretty/*.kicad_mod` members. The
  synthetic examples need no global library entries.

The schematic uses the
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

## Footprint resolution

The stable logical footprint ID is independent of its `libraryId`. The latter
is the exact case-sensitive KiCad reference written to the sheet. The
examples explicitly select the project-local library. Its original, minimal
pad geometry is for connectivity tests only. The compiler also accepts
the four earlier external references without substituting a synthetic part.

| Symbol | Generated project member | Supported external reference |
| --- | --- | --- |
| Resistor | `ZudoSynthetic:R_Wide` | `Resistor_SMD:R_0805_2012Metric` |
| Resistor | `ZudoSynthetic:R_Narrow` | `Resistor_SMD:R_0603_1608Metric` |
| Capacitor | `ZudoSynthetic:C_Narrow` | `Capacitor_SMD:C_0603_1608Metric` |
| Test point | `ZudoSynthetic:TestPad` | `TestPoint:TestPoint_Pad_D1.0mm` |

Unknown members, incompatible symbol kinds or mismatched pad numbers fail
compilation without output. External references produce a
`compiler.external-footprint` warning per declaration. Their table entries
require real `.pretty` directories and matching `.kicad_mod` files under
[KiCad 10's standard footprint path](https://docs.kicad.org/10.0/en/kicad/kicad.html#paths_and_libraries_configuration)
(`KICAD10_FOOTPRINT_DIR`). The compiler cannot verify local installations.
Treat these links as unresolved until separately checked. The project-only
inspection adapter has no authority to search external libraries.

## Evidence and limits

Run `node --test packages/circuit/index.test.ts packages/compiler/index.test.ts`
for fast checks. The test reader reconstructs pin contacts from emitted
geometry, compares them with hand-written expectations and breaks a wire to
check that the test detects it. It covers this compiler's subset only.

Independent KiCad acceptance requires a compatible isolated CLI, fresh
schematic ERC with all severities and violation exit codes, XML netlist
and SVG export. Stage the complete tree for each example separately.
Require exit 0 and no ERC violations. Compare every reference, value,
footprint and terminal with the source and inspect ignored checks. As a
negative control, omit one module in a fresh copy and check for the expected
footprint link warning. Follow the [native protocol](../../docs/parity.md).
Physical pad verification, hierarchical sheets, PCB layout, manufacturing
and native sign-off remain outside this compiler.
