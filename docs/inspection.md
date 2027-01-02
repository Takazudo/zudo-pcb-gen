# Inspect an existing board

Project 3 is read-only. Use it for placements and stored geometry with
optional single-sheet terminal evidence. Use Projects 1 and 2 for authoring.
Inspection never writes the source or generates a replacement PCB.

## Inputs

Choose a new directory. Place an approved board at
`boards/input/probe.kicad_pcb`. Generate zpg.json there with Node 24.22.3.

```js
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const hash = name => createHash("sha256").update(readFileSync(name)).digest("hex");
const board = { id:"input", stem:"probe", pcb:hash("boards/input/probe.kicad_pcb") };
writeFileSync("zpg.json", JSON.stringify({version:3,product:"rack",boards:[board]}),{flag:"wx"});
```

Use an exact lowercase design ID of up to 20 characters. Each stem is
one filename component with up to 64 ASCII letters, digits, hyphens or
underscores, beginning with a letter or digit. Use the actual root stem
in the schematic's project instances. The host supplies only the named
resources. Include the SHA-256 fields `schematic` and `netlist` together
for the same stem and revision's .kicad_sch and .net files. Use a KiCad
vE S-expression export. A stale or unknown export should be left out.
Recheck provenance before updating hashes. Matching terminals cannot
prove the date of an export.

In an installed project run `npx zpg validate --json`, `npx zpg build`
and `npx zpg dev`. Only a successful build swaps the owned dist directory.
An invalid source leaves any previous static site intact. Check the current
validation result and revision before serving that directory. The CLI
reports inspection as incomplete. Strict mode exits 2. A terminal match
does not establish copper continuity, rule compliance or manufacturability.
The report distinguishes schematic components from physical footprints.

The public package entry points are `@takazudo/zudo-pcb-gen/project` for
`inspectProject(manifestBytes, resources, ticket?, signal?)` and
`readPortable(view)`, and `@takazudo/zudo-pcb-gen/kicad` for
`importProject` including [explicit library bindings](../packages/kicad/README.md).
The CLI does not discover or copy symbol or footprint libraries. To see
a synthetic two-board example in the source checkout, run

```sh
node --input-type=module <<'JS'
import { probePair } from "./packages/project/inspection-example.ts";
import { inspectProject } from "./packages/project/index.ts";
import { packViewer, stagePortable } from "./tools/pack-viewer.mjs";
const {manifestBytes, resources} = await probePair();
const view = await inspectProject(manifestBytes, resources);
await stagePortable(packViewer(), "probe-site", view, {board:"instance:slot0",theme:"auto"});
JS
```

A host can supply a reviewed intermediate board using a `prepared`
SHA-256 in place of all three native hashes. The resource at
`boards/<id>/<stem>.json` contains `{version:1, board}`. Use the
[board schema](../packages/project/inspection-types.ts) and the same
scoped IDs, including the design prefix. Prepared data supports
`board-only` with empty parts. This avoids asserting a correspondence
when only selected geometry is available. Keep omitted evidence in warnings.
Do not silently preserve obsolete pin or pad links when filtering.

## What the viewer shows

The portable viewer supports PCB, Copper, Parts, Checks and 3D wireframes.
Select a design or occurrence if there are several. Search for a part,
pin, pad or board net and use the Inspector to follow relationships.
Only verified repeated contacts share a logical pin. Each actual land and
pin occurrence keeps its own ID. Names can recur on different boards.
Clear selection before changing snapshots. IDs based on source offsets
and net indices have no continuity guarantee across revisions.

The optional inline assembly uses the Project 1 assembly shape with
`version:1`, instances and an empty pairs array. Use explicit transforms
in decimal mm. Omit a transform for an unplaced occurrence. Without
placement the board remains available locally. No cross-board electrical
connection is inferred. Stored zone fills can be stale. Copper shows
assignments, not paths. The manual viewer retains its separate copper
graph and schematic layout. Portable 3D shows board planes and anchors,
without dimensions for missing component bodies.

Check rights before distributing any output. Geometry, names, component
values and source hashes can themselves be sensitive. Model files, library
bodies and native source bytes are excluded. Board-level silkscreen is
excluded by default. Set `silk:true` on a design only after reviewing all
its included artwork. Supported silk lines and solid or outlined polygons
are drawn on their own side. Unsupported polygon layers and line styles retain a warning.
The synthetic example enables silk on just one design.

Use [PcbStage](embedding.md) with a pinned `expected` revision and an
independent iframe per inspector. The loader validates content and source
inventory. The snapshot checksum covers compact JSON in producer field
order excluding the top-level hash. Pin trusted assets independently.
A checksum is not a signature. A hash failure, stale response or unknown
version must never be used to promote a snapshot. After restoring the
expected bytes, reload or explicitly mount a new revision.

## Bounds and checks

The CLI reads up to six boards, 8 MiB per inspection resource and 24 MiB
combined, with a 256 KiB manifest. Portable compact JSON is capped at
12 MiB. Each design allows 1,024 footprints, 4,096 pads, 16,000 tracks,
4,096 vias and 200,000 combined polygon and outline vertices. A linked
import checks at most 512 raw single-sheet symbols and 2,048 pin
occurrences without laying out an authored circuit. The manual 256-symbol
and 4 MiB graph limits remain. The placed assembly allows 24,000 combined
anchors, outline vertices and mechanical pads (including both planes)
and 50,000 silk vertices, counting each occurrence. Cancellation is cooperative between
conversion phases. Use an isolated worker with a deadline for hard
interruption. Restart from the original verified inputs.

Run `node tools/verify-inspection-size.mjs` for the independent synthetic
preconversion check. It uses a 60-second subprocess deadline, 384 MiB V8
old-space ceiling and a post-run RSS assertion on Linux. It does not
measure authoring projection or supply process-group containment evidence.
Run `CHROME_BIN="$(command -v chromium)" node tools/verify-inspection.mjs`
for browser checks. Optional `--baseline` takes a trusted earlier viewer
package directory and `--shots` a new private output directory.
