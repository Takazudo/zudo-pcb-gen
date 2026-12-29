# Inspect a located assembly

Open the synthetic two-board starter in Fullset and choose **3D**. The same
controls work in the nested static build, offline document and embedded
project viewer when the host enables 3D. A project without an assembly
continues to use the single-board preview. The separate **Open PCB** file
picker has no product or occurrence identity.

- Choose an instance in **Board** or click a visible face, part or land.
  The picker and Inspector identify the occurrence. Mint marks the focused
  stock and selected contacts. Yellow marks the focused body or net.
  Select a pin in the Inspector to cross-probe. Names alone never link nets.
- **Isolate** frames the selected occurrence in its installed orientation.
  Toggle it off for the overview. Use **Hide** and **Show** in the Inspector
  to compare subsets. Hiding the focused board clears its selection.
  **Local** shows the selected board in its original frame. **Assembly**
  returns to the product. An unplaced instance has only the local view.
- Drag or focus the drawing and press the arrow keys to orbit. Shift pans.
  Wheel or + and − zoom. **Fit** or 0 recentres the current orientation.
  **Front** and **Rear** look along the product Z axis. **Reset** restores
  the product camera and shows all placed boards.

## Geometry and limits

The project reader supplies validated rectangular designs and rigid
occurrences. Each design contributes one local surface. Its axes are X right,
Y down, Z towards the front. The rear face is at zero and the front face at
the nominal thickness. Use millimetres throughout the preview, converting
the project datums from integer nanometres once. For each vertex apply
`world = rotation × (local − origin) + translation` before the common
orthographic camera. A 1.6 mm board at rear datum zero and another at
13.6 mm leave 12 mm between their facing planes. The synthetic panel also
turns 90° around Z. A stored rear pad is already flipped. Body-local
transforms precede placement and the rear camera changes only the view.

Projected face depth at each pixel determines both visibility and pointer
ownership. The renderer uses the same layer drawing as local mode, projecting
the opposite drill rim onto the visible face. A hole leaves earlier geometry
visible. The assembly canvas bounds its working buffers to about two million
pixels. Very small features can disappear at low zoom.

The snapshot carries outer tracks, front lands, through vias and front
box envelopes. Missing or mismatched bodies use amber placeholders.
The product format requires a nominal thickness and rectangular outline.
It cannot represent assumed or missing thickness, arbitrary outlines, rear
bodies, silk or fills. Invalid snapshots keep a previous view marked stale
when available. The independent single-file preview reports unsupported
outlines and assumed thickness separately. Unlocated instances are listed
as omitted, never placed at zero. This is a read-only illustration with
no clearance, collision, seating or fit checks.

## Synthetic checks

Run `node --test packages/scene/*.test.ts` for the independent gap,
rear slot, asymmetric body, rotated frame and depth cases. Run
`node --test packages/viewer/browser.test.ts` with CHROME_BIN set and again
with VIEWER_WEBKIT=1. The embedded test clicks calculated screen positions,
samples highlighted pixels on repeated designs, changes sides and size,
isolates and hides instances, then tests stale updates and recovery.
The separate `node packages/scene/verify-viewer.mjs` retains the file-picker
and unavailable-canvas checks. Run builds serially.
