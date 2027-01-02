# Read-only schematic layout

The drawing adapter accepts the existing browser snapshot v1. It keeps net
IDs and authored pin order, gives each row up to four ports and wraps long
nets along a continuous rail. Indexed names such as STEP[0] and STEP[3] form
a visual bus, with no implied intermediate bits or electrical joins. At
16 rows the next whole net starts a new page. Navigation selects its first
or last net through the shell. Full names stay in the inspector and SVG
titles. The adapter does not infer parts or connectivity from display text.

For structured designs use `generated(design)` from a validated logical
circuit or `imported(project, bytes)` with the corresponding KiCad vE
S-expression netlist. Supply a **same-revision** export. The netlist is the
authority for terminal assignments. Matching references, values and pin
numbers alone cannot detect a stale export with changed wiring. No XML,
wire inference, editable round trip or hierarchy support here. Imports
require verified instances and one sheet, up to 256 symbols and 2048
pins. Unknown shapes use pin blocks. Import IDs are snapshot-local, so
drop imported selection and bindings on resource replacement.

The separate `importedForInspection` path reads up to 512 symbols and 2048
pins for preconversion only. Both readers count instances before grouping.
Repeated pin numbers within one symbol share the export's single contact.
`occurrences` retains every pin ID in file order. The first ID identifies
the contact for selection. Every mapped copper pad must agree on its net.

Verified single-output PWR_FLAG markers excluded from both BOM and board
are recorded in `powerFlags` without inferring a connection. Board-only
REF** holes require distinct UUIDs, explicit placement and BOM exclusions,
and only unnumbered, unconnected non-plated drills. They remain on the
board and in `compareParts(...).mechanical`, outside component matching.

`layout` groups connected components by breadth-first walk. One horizontal
channel per contact and a distinct vertical lane for each overlapping net
keep branches separate. A filled dot is a junction, a gap is a crossing.
The structured renderer draws resistor, capacitor and test-point symbols,
or a numbered block. It retains nonparticipating pin positions during
isolation, with muted dots. This is a new presentation in display units.
It never edits the board or sheet coordinates.

Use `pairBoard(sheet, board, "local")` for the generator's slash-prefixed
local labels and `"exact"` for already resolved imports. Only bind within one
accepted project snapshot. Check the complete reference, pin and net sets
before probing. `onBoard(contact)` returns all corresponding electrical
pads. `onSheet(pad)` returns the logical pin. Discard the pair on revision
change. A matching assignment does not establish physical continuity.

## Reproduction

From the repository root with Node 24 and the locked dependencies installed:

```sh
node --test packages/schematic-layout/index.test.ts
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 node packages/schematic-layout/verify-viewer.mjs
VIEWER_WEBKIT=1 VIEWER_SHOTS=1 node packages/schematic-layout/verify-viewer.mjs
```

The last command requires Playwright WebKit and its system libraries.
WEBKIT_BIN optionally provides its launcher. The opt-in check builds
the production viewer and verifies the asset inventory before exercising
the application menu and file pickers. Run the browser commands sequentially
in a checkout because they share an output directory. The pad projection
uses normalized positions and logical guides, without layer or copper claims.
The sequencer is an original synthetic parser example with an independently
authored netlist, without a native CLI result. Divider and parallel RC use
the existing synthetic compiler and generator examples.

Compare the screenshots in the printed directory. The SPA and offline
document use the same viewport, DPR 1, en-US, dark and reduced motion.
Check the dense drawing for label intersections, the menu for clipping,
the step bus for independent nets, the divider tap for its junction dot and
the parallel circuit for separate crossing and connection marks. Inspect
the captured keyboard target and the inspector together.

## Production integration

Use Open JSON for drawing v1. For structured designs, choose **Open circuit
files…** in the application menu and select the matching files together.
See [the viewer guide](../../apps/viewer/README.md) for names and limits.
The production shell maps each accepted drawing to its own structured sheet
and lands. A changed manifest discards the page cursor. An equivalent read
keeps the page anchor and selection. Reopening files always starts a fresh
session, even if the bytes match. No fixture query parameters or embedded
project data are needed to open a group.

The browser check traverses all 64 backplane pages using Enter and checks
512 distinct terminals. At J64 it selects LINK[4], zooms and pans, refreshes
and verifies the page, camera and inspector. Reopening returns to J1. The
ordinary viewer test includes a focused regression for this at 821px.

Reference choices follow the compact controls of zudo-pattern-gen 565d764,
the keyboard target and focus behavior of zudo-text 9e41823 and the overlay
ownership of zudo-doc-cloud 1fcfe2e. The host keeps its zudo-react mount,
Wind control gap and fixed menus outside the transformed sheet. The feature
reuses --panel, --line, --muted and --accent. See zudo-front-builder
4595c13 on client scripts and mounting, zudo-css-wisdom 164bb6a on spacing,
stacking and states and zudo-test-wisdom 5620682 on independent oracles,
execution tiers, visual checks and native boundaries. Browser evidence
does not cover Tauri, native KiCad or platform-specific behavior.
