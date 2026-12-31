# Copper inspection

This browser entry consumes the validated KiCad board projection. Supply its
diagnostics and matching parsed board document to check the pad geometry. No original
bytes, schematic data, native reports or project files are modified.

```ts
const { board, documents } = result.snapshot.data;
const graph = inspectCopper(board, result.diagnostics, documents.get("board.kicad_pcb"));
const bus = graph.search("J7.1")[0];
if (bus && bus.pads.length >= 2) {
  const [a,b] = bus.pads;
  const route = bus.path(a!.id,b!.id);
  const via = route?.items.find(i=>i.kind==="via");
  if (via) {
    const cut = bus.simulate([via.id]);
    console.log(cut.groups.length, cut.path(a!.id,b!.id));
    const restored = cut.simulate([]);
  }
}
```

- A net name describes the assignment in this board revision. Terminals group
  by footprint occurrence and pin. Each physical pad remains a separate object.
  Pads, vias and traces retain their source UUID identities where available.
  Generated local keys, including individual zone fills, expire on refresh.
- The contact graph joins only touching objects on the same assigned net with
  a common copper layer. A plated pad joins its listed copper layers. Vias
  span the inclusive range in stack order. A path uses one breadth-first walk.
  Islands include disconnected bare copper. Groups include only islands with
  pads. An open between pads can exist even with a single assigned terminal.
- Shape cores use half-nanometre integers and exact wide orientation and
  distance products. Rotations, radius conversion and arc interpolation round
  to the grid. Arc chords target at most 1 µm sag before rounding. Tiny gaps near
  approximate shapes require native verification. Circular and oblong bores
  exclude wholly contained contacts. The pad anchor locates the drill. A local
  offset moves the copper flash with the pad rotation.
- Each stored filled polygon is one conductor with even-odd interior. Retraced
  hole seams cancel. Outlines, keepouts, NPTH, non-copper windows and bare
  net assignments create no contact. The model assumes valid, already filled
  rings. It cannot refill, check freshness or reconstruct copper cut by holes
  elsewhere in the board. Omitted geometry can leave incomplete nets. Consult
  warnings and limited before interpreting a result.
- Root board polygons (`gr_poly`) on copper layers are excluded from contacts,
  drawing and path calculations. An assigned polygon puts its net in
  `limited` even if it has no other objects. Partial nets show the groups
  found in supported geometry. A missing path on such a net is inconclusive.
  Unassigned polygons produce a board warning even on an empty graph.
  Mask, silk and Edge.Cuts polygons do not limit electrical results.
- Path estimates sum full centreline lengths of included tracks and arcs.
  Plane and barrel travel are excluded. Overlaps can skip objects. This
  estimate is unsuitable for length matching. There is no cross-net short,
  clearance, current, thermal, schematic parity or fabrication qualification.

## Rounded and chamfered corners

The board projection alone cannot establish the absence of chamfers. A
roundrect requires a matching source path, digest and pad span. Omit the
pad and mark its assigned net incomplete if evidence is missing or if the
pad declares chamfers. Such a net remains discoverable even when all its
pads are omitted. No chamfered pad shape is inferred.

To repeat the synthetic comparison from the repository root with KiCad
10.0.9, use an empty temporary output directory.

```sh
out="$(mktemp -d)"
node --input-type=module - "$out" <<'JS'
import { writeFileSync } from "node:fs";
import { cornerExample } from "./packages/connectivity/corner-example.ts";
for (const name of ["plain", "cut"]) {
  writeFileSync(process.argv[2]+"/"+name+".kicad_pcb", cornerExample(name==="cut"));
}
JS
for name in plain cut; do
  kicad-cli pcb drc --format json --severity-all -o "$out/$name.json" "$out/$name.kicad_pcb"
done
```

The rounded control had zero unconnected items. Clipping its top left
corner produced one unconnected item and a dangling track. Both reports
had two fixture library warnings. The inspector connects the control and
reports the chamfered variant as incomplete. This comparison concerns
only the synthetic corner contact.

## Inspect a board

In the [production viewer](../../apps/viewer/README.md), choose **Copper**
in the view bar, select **Copper inspector** from the application menu or
press **C** outside a text field. Both `/` and `/offline.html` use the same
command. The inspector opens on a synthetic example. **Open PCB** reads a
local KiCad board up to 4 MiB. **Refresh** rereads that file snapshot.
Reopen to choose new bytes. There is no filesystem watcher.

The inspector links board assignments, physical pad groups and the layered
drawing. Selecting a physical object sends a momentary `copper-probe` event
on `#viewer`. Its ID belongs to this board. The separate JSON illustration
retains its own selection and camera.

A failed refresh keeps the last valid drawing marked stale. A successful
refresh dismisses old menus, clears the simulated cut and drops selections
that lost their assignment. If the focused control disappears, focus returns
to the drawing. Shift+F10 there targets the rendered selection or the first
rendered active object when the selection is hidden. Escape returns from the
menu to its opener before closing the inspector.

## Verification

From the repository root, run the browser suites separately. The second
command verifies the production asset inventory and exercises the disposable
feature harness as well as the built SPA and offline document. The third
requires Playwright WebKit and its runtime dependencies.

```sh
npm ci --ignore-scripts
CHROME_BIN="$(command -v chromium)" npm run verify
VIEWER_WEBKIT=1 VIEWER_SHOTS=1 node --test packages/ui/viewer.test.ts
```

The production tests cover 390, 819, 820, 821, 822 and 1440 pixels. Set
`VIEWER_SHOTS=1` for local screenshots in ignored `test-results`.

The example is an original synthetic breakout. GATE branches to a monitor.
Trace J1.1 to J2.1, isolate the path and simulate removing its via. Restore
the via before simulating another cut. When pads are disconnected, the
drawing legend and the pad list share numbered colors. Selecting a path
endpoint reveals its layers. Compare RETURN, which uses a stored pour.
Use slash for search,
Shift+F10 for contextual actions, arrow keys on the drawing to pan, plus
or minus to zoom and zero to fit. Escape dismisses the active menu first.
The inspector reuses the shell's control height, inset, gap, line, panel
and accent tokens. Its overlay stays outside the transformed drawing.
