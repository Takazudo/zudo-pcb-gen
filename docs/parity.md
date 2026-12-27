# Feature and verification matrix

Only the first row has foundation implementation evidence. Every subsequent
row is a future gate. A fixture match covers just the measured properties.
An unrun check is unknown, even when a neighboring test passes.

| Area | Owner and status | Independent acceptance evidence |
| --- | --- | --- |
| Units, identities, input revisions, packaging | A, implemented | Exact decimal boundaries, duplicate and race negatives, independent manifest vector, staged hashes and browser signal/CSS verification |
| KiCad project import and round trip | B, pending | Versioned native load, multi-sheet identities, library resolution, unknown data preservation, export and semantic comparison |
| Application shell and snapshot inspection | C, pending | Actual built offline and browser routes, keyboard and pointer commands, focus and geometry, paired visuals and separate review |
| Circuit JSON and compiler | D, pending | Versioned schema, deterministic logical output, invalid input diagnostics and independent pin/net expectations |
| Copper tracing | E, pending | Geometric contact versus logical intent, same-net cuts, cross-net faults, plated spans, layer changes, zones and fill freshness |
| Board and component 3D | F, pending | Compare origin, transforms, holes and model placement against native output. Exercise missing assets and WebGL fallback |
| Schematic to board | G, pending | Preserve existing placement and routing, compare independently exported pin sets and board parity |
| Interactive schematics | H, pending | Net topology, readability, cross-probing and deterministic rendered examples |
| Local desktop | T, pending | Authorized project scope, consecutive saves, stale recovery and real packaged native events |
| Documentation and agent workflow | I, pending | Rebuild from readable source and reproduce a change without hidden state |
| Placement, routing, checks and fabrication preparation | J, pending | Native ERC, DRC and parity with negative controls, independent plot and drill readback, assembly orientation and vendor-specific review |
| Integrated acceptance | K, pending | Fresh end-to-end build, exact-head checks, human, native and platform gates, explicit remaining exceptions |

## Native reference protocol

The available CLI reported 9.0.2. The required 10.0.x deliberate-fault suite
is **NOT RUN**. No native baseline, manufacturing or platform qualification
is claimed. B must record version, enabled flags from the installed command,
fixture revision, rule configuration, command status, ignored checks and
new report bytes. Use a disposable project copy, isolated writable profile,
cache and library tables and a fresh output directory per case.

Use [the 10.0 manual](https://docs.kicad.org/10.0/en/cli/cli.html) for
`sch erc` and `pcb drc --schematic-parity` with JSON, all severities and
`--exit-code-violations`. Require normal exit 0 and clean relevant arrays
on the positive control. For separate disconnected copper and wrong-value
controls require normal exit 5 **and** the intended violation in fresh
`unconnected_items` and `schematic_parity` respectively. Validate schema,
project identity and expected objects. Signals, timeout, missing reports,
wrong issue classes, stale success files or an incomplete suite never pass.
Inspect excluded checks before drawing conclusions. No unchanged retry after
a denial. Record unsupported environments explicitly.

The [IPC guide](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/)
places headless IPC in 11. Versions 9 and 10 require a running GUI for IPC.
Feature-detect that capability separately. Do not assume
[development CLI features](https://docs.kicad.org/master/en/cli/cli.html)
on 10. [SWIG bindings](https://dev-docs.kicad.org/en/apis-and-binding/pcbnew/)
were deprecated in 9. Prefer native files and versioned CLI reports.
