# Read-only 3D inspection

`readScene(bytes, manifest?)` uses the browser KiCad importer. The source is a
single explicitly opened board. Model strings are opaque keys in a caller-owned
map of approved local box envelopes. No filesystem lookup, URL fetch, library
expansion, native CAD decoding or path normalization occurs. Missing models get
translucent amber 1.2 × 0.8 × 0.6 mm placeholders. Bare mounting holes without models stay bare.
Alongside NPTH-only footprints, this covers a single unassigned, centered
circular plated pad with a smaller concentric round bore and copper on both
sides when the footprint excludes both BOM and position-file output. This
keeps the drill, copper and mask openings. Explicit models and their visibility
flags take precedence. Names and reference prefixes play no part in this rule.

## Coordinates and limits

Board coordinates are absolute millimetres, X right and Y down. Z zero is the
nominal rear face, positive toward the front. A model uses millimetres, X right,
Y up and Z out from the seating plane. Apply scale, negative X/Y/Z rotations
in degrees and offset before turning the rear body around local X, then rotate
in the board frame and translate to the footprint. Stored pads already include
the back flip. The rear camera turns the whole assembly around screen X.

The renderer projects extruded stock, drill rims and box faces orthographically
on a Canvas 2D surface. This avoids requiring WebGL. Board-level Edge.Cuts may
contain one outer contour and separate interior cutouts. Each may be a rectangle,
polygon, circle or closed chain of lines and three-point arcs in any source order.
Endpoint coordinates must match exactly. The scene approximates curves with
chords (maximum sagitta 0.01 mm, maximum angle 15°), retaining the supplied
points and axis extrema. The preview permits 4096 vertices total and radii
up to 1,000,000 mm.

Open or branching chains, degenerate contours, multiple outer boards, nested
islands, footprint Edge.Cuts and unsupported shapes produce errors. Orientation,
area and containment checks preserve integer nanometres for source points.
The same checks use a 2⁻²⁰ nm grid for computed chord vertices. This extra
precision only limits numerical rounding. Curves remain approximations, so
a self-contact between samples on one contour may be missed. With curves
present, separate contours within 0.02 mm plus a rounding margin are rejected
as ambiguous. These checks do not verify native geometry or component collisions.

Occlusion uses painter ordering. Body seating, nominal thickness, finishes, pad outlines
and mask openings are illustrative. Only outer copper, stored fills, through
vias and board-level line silk are shown. No mask expansion, silk text,
footprint graphics or internal stack reconstruction. Arc tracks use two
chords. The status lists copper, mask and silkscreen layers with omitted
board-level `gr_poly` artwork. These graphics remain in the original source.
Edge.Cuts polygons still define stock and cutouts. This preview cannot
establish assembly clearance or fabrication safety.

## Inspect a board

Choose **3D** or press **3**, then use **Open PCB** on the toolbar or application
menu. Try `packages/scene/fixtures/prism.kicad_pcb` and highlight **Lamp**.
The full stage shows the separately opened PCB. The JSON snapshot and copper
inspector have independent identities, even when names match. Returning to
Board restores its selection and camera. Returning to 3D restores the PCB,
camera, mask, parts and highlight. A successful file reopen clears the
highlight because a file picker cannot establish continuity. Invalid reads
retain the last drawing and highlight with a stale warning.

Drag or press arrows to orbit. Hold Shift to pan. Use + and − to zoom, 0 to
fit and / to focus the PCB net list when available. Escape closes an overlay
first, then clears only the PCB highlight and returns focus to the canvas.
A host with verified identity can pass an approved manifest to `sceneView`
and call `preview.load(blob, label, selectedNetName)`.

## Verification

- `node --test packages/scene/scene.test.ts` checks independent coordinates,
  shuffled edges, slots, assumed thickness, model transforms and fallbacks.
- `node packages/scene/verify-native.mjs` uses KiCad CLI 10.0.x in a temporary
  directory. It generates an asymmetric STEP marker and compares missing and
  populated GLB exports at a 10 × 20 mm origin. XY tolerance is 0.000001 mm.
  Z allows 0.1 mm for this fixture's omitted coating and copper. KiCad 10.0.9
  exported a 1.91 mm substrate for the nominal 2 mm stack.
- Run `CHROME_BIN=/path/to/chromium node packages/scene/verify-viewer.mjs`
  under the local heavy guard. This runs the shared production viewer suite
  filtered to 3D. It builds and checks the asset inventory, then serves the
  actual SPA and standalone document via intercepted localhost requests.
  It checks widths 390, 819, 820, 821, 822 and 1440, keyboard and pointer
  controls, identity, focus, highlighting, stale recovery and camera retention.
  Set `VIEWER_SHOTS=1` for synthetic captures. Run again with `VIEWER_WEBKIT=1`
  and an installed Playwright WebKit runtime. Run the engines sequentially
  since both build in the same output directory.

## Review follow-up

Footprint cutouts are unsupported. The native verifier checks that KiCad
exports both a circular and rectangular wall before requiring explicit rejection
by this preview. It also checks that only the visible STEP marker survives
explicit hide flags. Invalid silk endpoints or nonpositive widths retain the
previous drawing and its selected PCB net.

Reference labels are inspection overlays. Crowded labels may be omitted to
avoid drill openings, line silk and other labels. Small translucent amber
placeholders can still overlap openings. Toggle Parts off for bare stock.
Pointer events reach document-level menu dismissal. The scene suspends the
stage drag handler while mounted and restores it on detach.
