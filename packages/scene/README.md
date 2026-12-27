# Read-only 3D inspection

`readScene(bytes, manifest?)` uses the browser KiCad importer. The source is a
single explicitly opened board. Model strings are opaque keys in a caller-owned
map of approved local box envelopes. No filesystem lookup, URL fetch, library
expansion, native CAD decoding or path normalization occurs. Missing models get
translucent amber 1.2 × 0.8 × 0.6 mm placeholders. Bare mounting holes without models stay bare.

## Coordinates and limits

Board coordinates are absolute millimetres, X right and Y down. Z zero is the
nominal rear face, positive toward the front. A model uses millimetres, X right,
Y up and Z out from the seating plane. Apply scale, negative X/Y/Z rotations
in degrees and offset before turning the rear body around local X, then rotate
in the board frame and translate to the footprint. Stored pads already include
the back flip. The rear camera turns the whole assembly around screen X.

The renderer projects extruded stock, drill rims and box faces orthographically
on a Canvas 2D surface. This avoids requiring WebGL. Only one simple rectangle,
polygon or straight closed line loop is supported. Curved edges and multiple
loops and footprint Edge.Cuts fail closed. Self-intersections and collisions are not checked. Occlusion
uses painter ordering. Body seating, nominal thickness, finishes, pad outlines
and mask openings are illustrative. Only outer copper, stored fills, through
vias and board-level line silk are shown. No mask expansion, silk text,
footprint graphics or internal stack reconstruction. Arc tracks use two
chords. This preview cannot establish assembly clearance or fabrication safety.

## Shared shell handoff for #13

Import `sceneView` from `./features/scene/index.ts` in the viewer client.
Create `const preview = sceneView()` once. Call `preview.detach()` before
replacing the stage children and `return preview.mount(stage)` in the 3D
branch. The existing display snapshot has no physical geometry. Open PCB reads
a separate KiCad file with its own net selector. A host with verified identity
can instead call `preview.load(blob, label, selectedNetName)` and supply its
approved manifest to the constructor. Do not imply that unrelated snapshot
nets correspond. Update the reviewed viewer asset inventory and recheck both
routes when integrating. The current production shell is unchanged.

## Verification

- `node --test packages/scene/scene.test.ts` checks independent coordinates,
  shuffled edges, slots, assumed thickness, model transforms and fallbacks.
- `node packages/scene/verify-native.mjs` uses KiCad CLI 10.0.x in a temporary
  directory. It generates an asymmetric STEP marker and compares missing and
  populated GLB exports at a 10 × 20 mm origin. XY tolerance is 0.000001 mm.
  Z allows 0.1 mm for this fixture's omitted coating and copper. KiCad 10.0.9
  exported a 1.91 mm substrate for the nominal 2 mm stack.
- Run `CHROME_BIN=/path/to/chromium node packages/scene/verify-viewer.mjs`
  under the local heavy guard. The test applies the proposed handoff to a
  disposable copy of the real ZFB shell and serves its built offline document
  at localhost via intercepted requests. It checks the 390, 819, 820, 821, 822
  and 1440 px layouts, keyboard and pointer controls, net highlighting,
  unavailable/invalid/stale/recovered states and menu focus. Set VIEWER_SHOTS=1
  for local synthetic captures. Independent review and shared-route acceptance
  are separate gates.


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

Serial integration still needs the shell owner to distinguish the independent
PCB selector from the JSON snapshot title, nets and inspector, and to reconcile
Escape, highlight clearing and focus return across view changes. Verify these
in the actual shared routes after integration. The disposable test covers
outside clicks, native button focus return, stale recovery and drag isolation.
