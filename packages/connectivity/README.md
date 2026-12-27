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

## Viewer handoff

The entry in apps/viewer/src/features/copper/index.ts exports openCopper().
Call it from the shared command dispatcher with a focused opener. An optional
callback receives the selected physical object for host cross-probing.
The modal pairs a logical assignment list and physical pad groups with a
layered drawing. Open PCB reads a single local KiCad board up to 4 MiB.
Refresh rereads that file snapshot. Reopen to choose new bytes. A failed
refresh retains the last good view marked stale. A fresh open clears state.
A successful refresh dismisses old menus, clears the simulated cut and
drops selections that lose their assignment. No file watching.

The existing v1 drawing is illustrative. It supplies no physical geometry.
Until the shared owner connects the command and reviews the asset inventory,
run the disposable integration harness from the repository root.

```sh
npm ci --ignore-scripts
npm run check
node --test packages/connectivity/index.test.ts
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 node --test packages/connectivity/viewer.test.ts
```

The harness builds a temporary ZFB shell with a Copper button. It exercises
the root and offline document at 390, 819, 820, 821, 822 and 1440 pixels.
Set VIEWER_WEBKIT=1 for Playwright WebKit. Captures stay in ignored
test-results/copper. The production command, updated asset hashes and a
separate visual review are still integration gates.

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
