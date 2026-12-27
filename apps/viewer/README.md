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

Select PULSE or search for TP3. Switch to Schematic with 2, then return with
1. Each drawing retains its own camera. Secondary click a different row or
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
are display units within 640 × 400. Lines join authored points. The schematic
is a logical pin strip. Neither view establishes electrical connectivity.
Long pin labels can overlap on dense drawings. Full labels are in the inspector.
The demo is an original illustrative breakout drawn in src/demo.ts.

## Extending the application

- Project implements the shared SnapshotReader over Drawing. An adapter maps
  validated domain objects to this projection, retaining stable net IDs. Keep
  physical geometry and sheet transforms in domain adapters. Extend the
  projection explicitly for new features. Checks and 3D indicate missing
  results until real providers exist.
- Pass the chosen Project to open in src/viewer.client.tsx. Session.open
  starts a fresh epoch and releases the previous subscription. A watcher
  returns an unsubscribe function and invalidates before asynchronous work.
  The host owns capability checks, watcher filtering and the debounce inside
  the cancellable read. Return the exact ticket, origins, revision and
  diagnostics. A failed refresh keeps the old drawing marked stale. A
  disappeared net clears isolation and selection. Browser Refresh rereads the
  selected File snapshot. Reopen to choose new bytes. No filesystem watch,
  editing, arbitrary path bridge, Tauri runtime or KiCad processing here.
- Shell mounts once with zudo-react. A status signal and imperative SVG layer
  share the same session. Commands in run take a captured net ID across the
  toolbar, menu and keyboard. The popup and native dialog live outside the
  transformed stage. Escape exits the inner menu first and never resets zoom.

## Verification

```sh
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 npm run verify
```

The optional captures go to ignored test-results. Compare board, edge menu
and stale states across both documents at 390, 820, 821 and 1440 × 900,
DPR 1, dark, reduced motion, en-US. Playwright fulfills only built assets at
a localhost origin and rejects external requests. This tests the standalone
bytes with no network dependencies. Direct file-scheme access, WebKit,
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
