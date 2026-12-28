# Feature and verification matrix

[Integrated qualification](qualification.md) records the synthetic inputs,
checks and evidence boundaries for [K](https://github.com/Takazudo/zudo-pcb-gen/issues/6).
A passing row covers only the listed behavior. Each link leads to the
corresponding contract or test. No general KiCad equivalence is established.

| Area | Measured software behavior | Open limits |
| --- | --- | --- |
| [A · Foundation](../packages/contracts/index.test.ts) | Units, identities, revision races, file policy and approved host assets | The four-asset probe is a build test. Use C for the application. |
| [B · KiCad](../packages/kicad/README.md) | Versioned projection, repeated sheets, local libraries, original bytes and targeted value preview | Host supplies authorized files. No arbitrary project rewrite or lossless semantic round trip claim. |
| [C · Viewer](../apps/viewer/README.md) | Built SPA and standalone document, commands, focus, keyboard, pointer, refresh and stale states | English, fixed dark palette, browser file snapshots. No automatic filesystem watch. |
| [D · Compiler](../packages/compiler/README.md) | Circuit v1 validation, deterministic output, independent terminal expectations and local synthetic footprints | Limited symbols, topology and library mappings. External parts unverified. |
| [E · Copper](../packages/connectivity/README.md) | Same-net contact, physical pad occurrences, layer spans, simulated cuts and stored fill polygons | Cannot establish fill freshness, cross-net clearance or DRC. |
| [F · Scene](../packages/scene/README.md) | Canvas 2D projection, holes, box transforms, missing bodies and unavailable-canvas fallback | Illustrative surfaces and envelopes. No arbitrary CAD model import or collision check. |
| [G · Board generation](../packages/board-generator/README.md) | Explicit placement, routed identity, receipt replay and stale-board rejection | Generated subset only. No preservation guarantee for arbitrary native edits. |
| [H · Schematics](../packages/schematic-layout/README.md) | Terminal mapping, multiple lands, page navigation and cross-probing in the structured view | Single-sheet imported projection needs a matching export. Matching pins alone cannot prove freshness. |
| [I · Field guide](workflow/README.md) | Two regenerated examples, source change, checked verification table and internal links | Empty component catalog. CAD and placement evidence remain absent. |
| [J · Routing](../packages/router/README.md) | Additive library proposals, bounded rules and in-memory Route RC interaction | Imported boards are inspection-only. General project routing, persistent edits and save conflict handling remain open. |
| [J · Artifact checks](../packages/fabrication/README.md) | Synthetic plot, drill, assembly and receipt checks. Historical native results are linked in K. | Limited dialect and profiles. Approval remains false. No qualified parts, vendor or fabrication acceptance. |
| [T · Desktop](qualification.md#desktop-experiment) | A signed macOS debug build at `370552a` passed folder selection, stale recovery, rapid saves and project switching for one read-only `drawing.json`. | No native rerun with the later viewer change. Packaged Linux UI, release signing and notarization remain unverified. |
| [K · Integration](../tests/qualification.test.mjs) | Both routed examples re-imported across schematic, copper, scene and preflight checks. [Foundation at `0f3f55c`](https://github.com/Takazudo/zudo-pcb-gen/actions/runs/52232949546) passed 156/156. | Root CI exercises the browser builds. Desktop and native KiCad results apply only to their recorded revisions. Hardware and vendor acceptance remain open. |

## Native reference protocol

K found CLI 9.0.2. The required fresh 10.0.x deliberate-fault suite is
**NOT RUN** here. See [prior synthetic evidence](qualification.md#native-evidence)
for the specific revisions and cases tested elsewhere. For an authorized
native run record the version, enabled flags from the installed command,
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
