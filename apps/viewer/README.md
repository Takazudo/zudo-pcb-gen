# Inspecting a projection

From the repository root with Node 24.22.3 run the following.

```sh
npm ci --ignore-scripts
node apps/viewer/build.mjs
python3 -m http.server 3000 --bind 127.0.0.1 --directory apps/viewer/dist
```

Visit http://localhost:3000/ for the ZFB SPA or /offline.html for the same
application with scripts, CSS and the ZFB notice inlined. Use localhost or
another secure context for Web Crypto. The root build script is a separate
nonvisual test. No runtime services or package downloads are required.

Select PULSE or search for TP3 and press Enter to inspect the first result.
Escape clears the filter. Switch to Schematic with 2, then return with 1.
Show on board reveals the target layer. Switching views alone preserves
layer choices. Opening a new snapshot resets zoom even on an empty drawing. Each drawing retains its own camera. Secondary click a different row or
press Shift+F10 on a pin group to inspect its net. Use the application menu for
shortcuts. On narrow screens the panels become horizontal scrolling strips.
The interface currently uses English and a fixed dark palette.

## Data contract

Open JSON reads a user-selected UTF-8 file up to 1 MiB. For example save this
independently authored drawing as signal.json.

```json
{"version":1,"title":"Signal example","nets":[
  {"id":"sync","name":"SYNC","layer":"F.Cu",
   "pins":[{"label":"A.1","x":130,"y":120},{"label":"B.2","x":510,"y":260}]}
]}
```

Each unique opaque ID represents one net with an ordered list of 2–64 pins
on F.Cu or B.Cu. Up to 128 nets, including zero. Labels are 1–160 characters.
See [parseDrawing and Project](../../packages/ui/project.ts). Coordinates
are display units within 640 × 400. Lines join authored points. Schematic wraps
four ports per row and starts another page before the next net would exceed
16 rows. Indexed labels group visually, without merging distinct signals.
Select a net in search to reach its page. The inspector shows full labels.
The demo is an original illustrative breakout drawn in src/demo.ts.

## Structured inspection

From Board or Schematic, use **Application menu → Open circuit files…**.
Select one matching group together, up to 16 MiB per file.

- For a validated circuit, select `divider.json` and `divider.kicad_pcb`
  together. Substitute the actual project ID for divider. Use circuit v1
  (256 KiB limit) and its generated board with slash-prefixed local labels.
- For KiCad, select `rack.kicad_sch`, `rack.kicad_pcb` and `rack.net`
  together, substituting the project name. Use a single sheet and a resolved
  KiCad vE S-expression netlist exported from that same revision. Up to 256
  symbols and 2048 pins. A stale export with matching inventory and board
  assignments cannot be detected by these checks alone.

The schematic shows symbols, contacts and separate lanes for connected
signals. Use the page selector or focus Next schematic page and press Enter.
The + count gives the number of contacts for that signal on other pages.
Refresh rereads the chosen files and retains page, camera and surviving
selection for unchanged inputs, even when the selected net is on another
page. Select the net again to reveal it. Use Show on schematic on a board
pad or search for a unique full terminal label such as J64.4 to navigate
to its page. Opening a new group resets the page, camera and selection.

The Board tab displays normalized pad locations with logical guide lines.
One pin may map to several lands. Select either land to inspect the same
logical terminal. Use Shift+F10 on a signal to switch between its board
and schematic views. These guides do not establish copper connectivity,
layer membership, board dimensions or manufacturing readiness.

**Copper** (C) and **3D** (3) use the PCB from the accepted group. Choose
OUT or R1.2 on the divider to highlight /OUT. Selecting a contact marks
all its lands. Selecting one physical pad narrows that choice. The 3D ring
marks the selected pad centre on a visible copper side. Use **Checks** to
separate read status, component correspondence, same-net continuity and
external checks. The importer compares exact values and footprint IDs when
available. It cannot date the files, verify library contents or run external
checks. The filename shortcut applies only to this manual group picker.

A missing property, conflict or stale read disables selection exchange with
Copper and 3D. The logical projection still shows terminal assignments
that passed the pin inventory check. A conflicting value or footprint also
blocks jumping between Board and Schematic. Copper inspection is limited
to 4 MiB. An unavailable graph or missing 3D outline leaves the other views
usable. Refresh reads the chosen snapshots again. Reopen all files together
to pick up disk edits.

**Open JSON** loads a drawing only. **Open PCB**, Copper **Example** and
**Route RC** inspect separate inputs without changing project selection.
Choose **Project PCB** in that tool, or leave and reopen it, to return to
the structured board. Route RC edits remain in memory in that example.

## Extending the application

- Project implements the shared SnapshotReader over Drawing. An adapter maps
  validated domain objects to this projection, retaining stable net IDs. Keep
  physical geometry and sheet transforms in domain adapters. Extend the
  projection explicitly for new features. Checks reports importer diagnostics.
  Project PCB bytes and the pad map belong to the accepted revision.
- Pass the chosen Project to open in src/viewer.client.tsx. Session.open
  starts a fresh epoch and releases the previous subscription. A watcher
  returns an unsubscribe function and invalidates before asynchronous work.
  The host owns capability checks, watcher filtering and the debounce inside
  the cancellable read. Return the exact ticket, origins, revision and
  diagnostics. A failed refresh keeps the old drawing marked stale. A
  disappeared net clears isolation and selection. Browser Refresh rereads the
  selected File snapshot. Reopen to choose new bytes. No filesystem watch,
  editing, arbitrary path bridge, or Tauri runtime here.
- Shell mounts once with zudo-react. A status signal and imperative SVG layer
  share the same session. Commands in run take a captured net ID across the
  toolbar, menu and keyboard. The popup and native dialog live outside the
  transformed stage. Escape exits the inner menu first and never resets zoom.

## Verification

```sh
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 npm run verify
# With Playwright WebKit and its runtime dependencies installed
VIEWER_WEBKIT=1 VIEWER_SHOTS=1 node --test packages/ui/viewer.test.ts
# Extended schematic scenarios on both production routes
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 node packages/schematic-layout/verify-viewer.mjs
VIEWER_WEBKIT=1 VIEWER_SHOTS=1 node packages/schematic-layout/verify-viewer.mjs
```

WEBKIT_BIN optionally specifies the Playwright WebKit executable. Captures
go to ignored test-results under each engine. Compare board, revealed net,
edge menu, search, empty and stale states across both documents at
390, 819, 820, 821, 822 and 1440 × 900,
DPR 1, dark, reduced motion, en-US. Playwright fulfills only built assets at
a localhost origin and rejects external requests. This tests the standalone
bytes with no network dependencies. Direct file-scheme access,
packaged native focus and actual watcher events require separate verification.

### Reference decisions

- R01 lab/ui.js and public/ui.css informed the 820px transition, search,
  selected copper contrast and paired views. A single layered drawing gives
  more room on small screens. Endpoint pathfinding, simulated faults and
  3D geometry remain separate features.
- zudo-text cdb8983, ui-components context-menu, use-context-menu,
  use-dialog-layer and tests informed keyboard anchors and focus return.
  Its Tauri bridge guidance motivates keeping host state out of the renderer.
- zudo-pattern-gen ed45b9a, composer-toolbar, composer-move-toolbar,
  shared/context-menu, dialog-shell and layer-panel context tests informed
  grouped view tools, explicit click targets and pressed controls.
- zudo-doc-cloud 1fcfe2e, anchored-menu, modal-layer, their tests and
  use-link-wizard informed fixed overlay placement and captured intent.
- zudo-css-wisdom 164bb6a app spacing, sizing, stacking and interaction states
  guided the 32px control, Wind control-gap 6px, 12px inset, hover media query
  and distinct focus ring. zudo-test-wisdom b43d20f levels, tiers, integrity,
  browser, visual and Tauri articles informed pure race tests plus real
  build, CSS, viewport and keyboard tests. ZFB 10.2.0 uses clientScript and
  mountClient per zudo-front-builder ad094dd client-scripts/client-rendering.
