# Product projects and portable views

A product composes named instances of [author circuits](../packages/circuit/README.md).
The original workflow below uses Project 1. Project 2 adds logical-only
circuits with explicit unresolved nets.
Schematics display that composition. Each board design has one independently
generated PCB. Assembly occurrences refer to designs and can have individual
locations. Opening a project never writes files.

## Try the public entry point

Run from the repository root with Node 24.22.3. Both recipes use the existing
synthetic divider and return fresh bytes.

```sh
node --input-type=module <<'JS'
import { divider, twoBoard } from "./packages/project/examples.ts"
import { readProject, compileProject, toView, readView } from "./packages/project/index.ts"
for (const recipe of [divider, twoBoard]) {
  const { manifestBytes, resources } = recipe()
  const project = await readProject(manifestBytes, resources)
  const snapshot = await compileProject(project)
  const view = readView(JSON.stringify(toView(snapshot)))
  for (const board of view.boards) {
    for (const net of board.nets) {
      const label = view.nets.find(n => n.id === net.id).name
      console.log(board.id, label, net.groups.length)
    }
  }
}
JS
```

The [entry point](../packages/project/index.ts) is pure and browser-compatible.
Only [the example adapter](../packages/project/examples.ts) needs Node.
Pass UTF-8 manifest bytes and a host-authorized `ReadonlyMap<string, Uint8Array>`.
Keys are exact virtual names. The reader never enumerates other files or
resolves paths, symlinks, URLs, libraries or models. The host must enforce
authorization and containment before reading. Legacy circuit, Layout and
manual viewer inputs remain independently usable.

The optional third argument is a [Request](../packages/contracts/index.ts)
for the product. The deterministic default is epoch 0, sequence 0. Interactive
hosts mint a fresh epoch on open, increment sequence before each invalidation
and check the whole request after both success and failure. Inputs are copied
before the first await. Revision covers exact manifest bytes (including settings),
all declared circuit and board resources, and the optional assembly. Extra
entries in the map have no effect. Hashes neither authenticate data nor prove
that external files are current.

`readProject` checks resource declarations and author circuits. `compileProject`
resolves references, projections, geometry and evidence into one ProjectSnapshot.
A failure rejects with a `ProjectError`. Iterate `error.diagnostics` for individual
codes, messages, remedies and origins. Use `error.message` for the combined
text. The singular `error.diagnostic` carries the first finding's metadata
and the combined text. A missing resource points to its declaration.

Paths start at `$` and array indices start at zero. Board validation collects
independent placement, segment and via row failures in that order. Parsing,
projection and dependent geometry checks can still stop at the first error.
Overlap coordinates identify the centre of the intersecting conservative
envelopes in mm. They do not establish electrical contact or clearance.
Keep the last valid snapshot visibly stale only within the same open project.

## Logical authoring in Project 2

| zpg.json version | Circuit versions | Portable view | Board and assembly |
| --- | --- | --- | --- |
| `1` | `"1"` | `1` | Existing v1 workflow |
| `2` | `"1"` and `"2"` | `2` | Only Circuit 1 blocks, existing v1 files and limits |

To migrate incrementally, set the manifest version to numeric `2`. Keep
the existing declarations and their Circuit 1 resources. A new logical
block can reference a resource whose version is the string `"2"`. Use
the same symbols, footprints, components, constraints and limits. Leave
the whole block unassigned, including after resolving its last open net.
Every logical definition with unresolved nets must have a block.

When only the upper resistor's first pin is known on IN, declare this
net in the Circuit 2 resource.

```json
{"id":"supply","name":"IN","status":"unresolved","terminals":[{"component":"upper","pin":"a"}]}
```

An unresolved net has exactly one real terminal. An ordinary net has
2–64 and omits status. Assign every declared pin exactly once. To finish
the net, remove the marker and add the actual peer in the same edit.
Keep the original net and pin IDs. A single pin on a sheet or in one
unassigned scope of a larger net does not imply unresolved intent.

The logical path checks the footprint catalog and occurrence references.
It produces no compiler files, inventory entries, pads or copper. Board
assignments and ports on Circuit 2 blocks fail before board projection.
Routes, illustrative models and assembly pairs must still resolve to
actual Circuit 1 design objects. `snapshot.data.logicalOnly` lists the
logical blocks separately from compiled unassigned Circuit 1 blocks.
Origins record each resource's own format version. The snapshot envelope
remains version 1.

View 2 adds `circuits`, one row per used definition with its `id`, string
`version` and `unresolved` array of local net IDs. Circuit 1 rows always
have an empty array. `readView` checks those declarations against all
pins of each scoped source across every assignment. It rebuilds each
unresolved local net's `status`, indices, diagnostics and sheet geometry.
For block `draft`, the example above retains `net:_:draft:supply` and
`signal:draft:supply` across completion. The Checks panel reports
`project.intent.unresolved` and opens the schematic. No unknown peer
becomes a route target or counts toward continuity. External verification
remains outside the project workflow.

## zpg.json

```json
{
  "version": 1,
  "product": "divider",
  "circuits": [{ "id": "divider", "file": "circuits/divider.json" }],
  "blocks": [{ "id": "stage", "circuit": "divider", "board": "front" }],
  "sheets": [{ "id": "input", "title": "Input stage", "parts": ["stage:input", "stage:upper"] }],
  "boards": [{ "id": "front", "file": "boards/front/board.json" }]
}
```

JSON records are closed. Use unique keys, plain integer tokens for counts,
versions and rotations, and exact decimal mm **strings** for lengths. Each
input is at most 256 KiB. IDs start with a lowercase ASCII letter, followed by
lowercase letters, digits or hyphens. Product, circuit, link and port IDs are
at most 32 characters. Block, board, sheet and occurrence IDs have a 20
character limit. Keep immutable IDs when changing labels, references or paths.

- Declare 1–32 unique circuit resources under `circuits/<stem>.json`. Each
  declaration ID matches its circuit `project`. The stem may change freely.
  Project 1 requires the string `"1"` in each circuit. Blocks reference definitions only.
- Declare 1–32 blocks and up to 256 component occurrences overall.
  Optional `refs` maps local component IDs to display references such as
  `{"upper":"R17"}`. Optional `board` is the default design. Optional
  `assignments` overrides it per component, for example
  `{"lower":"core","tap":null}`. Omitting a default leaves unspecified
  components unassigned. Those parts remain on sheets and lack physical probes.
  References must be unique on each board. Unassigned references are scoped
  to their block. A partial block also gets a logical compilation using its
  original Circuit references, which are unique within the definition.
  Occurrence references stay in the view and in each design projection.
- Provide 0–64 sheets. Each selects 1–256 distinct `block:component` occurrences.
  An optional short ASCII title supplies display text. Presentation order follows
  the sheet list and seeds automatic layout. A sheet can span boards and parts
  can appear on multiple sheets. One automatic sheet includes any remaining
  occurrences. An empty list requests automatic presentation throughout.
  No wire or net declarations belong to a sheet.
- Declare 0–16 designs. The view, the CLI report and the board list of the
  viewer follow this order. Each file must be `boards/<design>/board.json`.
  It is a [Layout v1](../packages/board-generator/layout.ts) in JSON, with
  numeric version 1, rectangular outline, two-layer stackup, placements,
  segments and vias inline. `component` accepts `block:component` and `net`
  accepts `block:net`. A bare source ID such as `upper` or `middle` is valid
  only when unique on this board. Every assigned part needs one placement.
  Each trace or via must use a local net. No autorouting or board inference.
- Optional `settings.models` supplies up to 256 illustrative front-side box
  envelopes. Each entry has exactly `part` (for example `stage:upper`),
  `library` (for example `ZudoSynthetic:R_Wide`) and `size` (for example
  `["4","2","0.9"]`, positive local XYZ dimensions up to 100 mm).
  Center XY at the component anchor, rotate by its angle, and place the bottom
  on the front surface. Missing or mismatched envelopes use placeholders.
  The board distinguishes missing, partial and full envelope coverage. No CAD
  assets are fetched.
- Optional `settings.notices` asks for [copper notices](#copper-notices).

`settings` needs at least one of these two entries.

### Copper notices

Nothing is checked unless the author asks for it. There is no default distance.

```json
"settings": { "notices": { "spacing": "0.2", "looseCopper": true, "viaInPad": true } }
```

Use any one or more of the three. They apply to every board of the project.

| Entry | Diagnostic | Reported when |
| --- | --- | --- |
| `spacing`, decimal mm above 0 and up to 10 | `project.copper.near` | Copper of two different nets on the same layer is closer than this distance. Exactly this distance is not reported. Vias count on both layers, pads on the front. |
| `looseCopper: true` | `project.copper.loose` | Connected tracks and vias reach no pad at all. Each such group is reported once, with its first ID. |
| `viaInPad: true` | `project.copper.via-in-pad` | The drilled hole of a via overlaps or touches a pad. |

Each notice is a warning with the copper ID in `object`. `peer` holds the second
copper or pad ID. A board lists up to 256 near pairs. Further pairs add
one `project.copper.more-near` for the board. Notices never change contact
groups, the validation status or `--strict`. Shorts, open nets and copper
outside the outline stay errors as before. A notice, or the lack of one,
is not a design rule check and says nothing about manufacturing or safety.

The view keeps the request in `notices`, with `spacing` in nm, and `readView`
recomputes the results. A view without the request has neither.

### Electrical identity

Parts use `block:component`, pins include the source symbol and pin IDs and
pads include the design, part, source footprint and number. All identities
are scoped to the product. Avoid colliding with typed IDs like `sheet:input`.
Never match by label, display ref, native UUID, list order or coordinates.

Each design gets a validated Circuit v1 projection. The local spelling of
`block:item` is `b<block-length>-<block>-<item>` so hyphens are reversible.
Longer than 32 characters fails. Shared identical library members use one
definition. Explicitly joined local nets keep every source alias and the
strictest maxPins bound. The lexically first alias supplies the projection ID
and display name. Duplicate labels on a design use distinct temporary Circuit
names in sorted order, skipping authored names. `board.names` carries this
translation. Circuit limits still apply, including 32 components and 32 nets,
2–64 terminals per projected net and unique references per board. Incomplete
logical projections fail. Missing physical contact on a valid projection
remains inspectable. There are at most 1024 routes and 8192 contact edges
per design.

### Ports and assembly

Declare optional `ports` on each block. Each names an actual local testpoint,
its pin ID and its source net. The two-board recipe declares the following
port on both the front and core blocks.

```json
{ "id": "out", "component": "tap", "pin": "tip", "net": "middle" }
```

Optional manifest `links` declare intended connections between these ports.
For example, one entry is
`{"id":"out","from":"front:out","to":"core:out"}`.
Only assigned synthetic TestPad terminals are supported. Use one distinct
terminal per port and one link per endpoint, up to 32 ports per block and
128 links. Cycles and redundant bindings fail. A same-design link joins local
intent without supplying copper. Splitting a source net between designs
requires explicit boundary links. Independent blocks with equal labels stay
separate. No connector model or arbitrary hierarchy is inferred.

Optional manifest `"assembly":"assembly.json"` references the actual
occurrences and physical pin pairs. The following example assumes both ports
and the intended link above.

```json
{
  "version": 1,
  "instances": [
    { "id": "base", "design": "core",
      "transform": { "origin": ["123","78","0"], "translation": ["0","0","0"] } },
    { "id": "panel", "design": "front",
      "transform": { "origin": ["123","78","0"], "translation": ["0","0","13.6"],
                     "rotation": [[0,-1,0],[1,0,0],[0,0,1]] } }
  ],
  "pairs": [{ "from": "panel:front:out", "to": "base:core:out" }]
}
```

Use 1–64 occurrences and 0–256 pairs. Each endpoint is
`occurrence:block:port`. A repeated design gets a new occurrence ID and
reuses the same local representation. Keep that occurrence ID with any
selection. A missing pair or assembly leaves the intended link missing.
Wrong, shared and correct peers report crossed, ambiguous and paired
respectively. Each participating occurrence needs exactly one peer for
each intended cross-board port. Unresolvable IDs, duplicate pairs and
same-design assembly pairs fail. Pairs never change local pad groups.

Omit `transform` for an unplaced instance (`null` in the view). Otherwise
supply both triples in decimal mm. Rotation defaults to identity. Rows of
the matrix are orthogonal signed coordinate axes, determinant +1. In board
coordinates X is right, Y down, rear Z is zero and positive Z points toward
the front. `worldPoint(transform, localNm)` computes
`rotation × (localNm − originNm) + translationNm` with wide intermediates
and checked signed safe integer nm. Divide by 1,000,000 once for scene mm.
Two 1.6 mm boards at these datums have 12 mm between facing substrate
surfaces. This establishes no clearance or mechanical fit.

## Portable ViewV1

`snapshot.data.boards` preserves each private projection, generation, original
receipt, pairing, inspection and scene. Use the projected circuit bytes and
layout with the generator's receipt and divergence checks for any separate
incremental workflow. Never substitute a product revision for a board receipt.
New projects generate each design once and check matching pins, values and
library members against the same PCB. The contact graph uses the connectivity
package's predicate and is compared with the inspector's pad groups.

Use `toView(snapshot)` for JSON. `readView` accepts data, text or UTF-8,
rebuilds sheets, link states, graph, groups, diagnostics, object ownership
and reverse mappings, and rejects conflicting derived data. It returns a
frozen JSON value. Text and byte inputs are limited to 32 Mi units and JSON
depth to 24. Treat labels as text. This is a structural consistency check,
not authentication or external verification.

- `parts[].pins[].signal` and `sheets[].wires[].net` refer to `signals[].id`.
  Each logical signal groups scoped author sources using intended links.
  The signal ID stays the same if a part loses its placement. For example,
  unassigning `stage:tap` and omitting that placement retains the three
  schematic terminals of OUT while only two of them have pads.
- `signals[].nets` lists the local projections. Each pin's `net` points into
  `nets`, which records aliases in `sources` and the design in `board`.
  A null board means an unassigned scope with no copper evidence. Use the
  logical signal for schematic highlighting and the selected board's local
  projection for physical highlighting. Crossed or missing assembly pairs
  leave the intended schematic connections intact.
- `symbols` records actual source pin IDs and numbers per circuit and symbol.
  Reusable component IDs must have consistent values, symbols, footprint
  bindings and pin assignments throughout their occurrences.
  `inventory` preserves each assigned component's board readback reference,
  value, footprint and paired terminals separately from the schematic data.
  Readback requires agreement in both directions before reporting a match.
  Missing or conflicting evidence invalidates the view. Regenerate earlier
  draft views lacking these fields from the author inputs.
- `objects` indexes by ID and owner.
  `reverse` lists sheet memberships and pin-to-pad arrays. Pads point back
  to pins. Follow a route's net or adjacent objects through `boards[].graph`.
- Board `start`, `end`, `thickness`, copper primitives and model dimensions
  use nm. View validation reuses the generator's supported envelope checks,
  including same-net pad and via overlap restrictions. Angles are clockwise
  microdegrees. Pads are front-side SMD, tracks
  are layer-specific and vias span both layers. `boards[].nets[].groups`
  includes only islands with pads. Sheet placement and wire coordinates are
  display units from schematic-layout.
- Diagnostics distinguish captured revision, component correspondence,
  disconnection, missing models, assembly faults, unassigned work and
  external checks not run. A drawing alone gives no physical evidence.
  No general KiCad, hardware or manufacturing qualification follows.

Run `node --test packages/project/*.test.ts` and
`node --test tests/qualification.test.mjs`. Moving `upper` from Y 71 to 74
without changing traces changes IN/OUT/GND pad groups from 1/1/1 to 2/2/1.
Removing only via `up` from the original gives 1/2/1.

For existing boards, see [read-only Project 3 inspection](inspection.md).
