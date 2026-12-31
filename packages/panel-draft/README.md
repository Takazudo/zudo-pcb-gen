# Experimental panel draft v1

One rectangular design can have zero parts, zero holes, zero graphics and
zero occurrences. The [pure TypeScript entry point](./index.ts) works in memory.
Installed project readers, layouts and commands do not consume this format.

## Try it

Run from the repository root with Node 24.22.3. This synthetic panel has one
through slot and one rear mask window.

```sh
node --input-type=module <<'JS'
import { parseDraft, projectOccurrence, serializeDraft } from "./packages/panel-draft/index.ts"
const draft = parseDraft(JSON.stringify({
  version: "panel-draft/1", id: "cover", thickness: "1.6",
  outline: { start: ["0","0"], end: ["20","10"] },
  holes: [{ id: "vent", kind: "slot", center: ["5","3"], size: ["4","1"], clockwise: 90 }],
  graphics: [{ id: "window", kind: "polygon", layer: "B.Mask", closed: true, filled: true,
    points: [["10","1"],["15","2"],["12","4"]] }],
  occurrences: [{ id: "top", design: "cover", transform: {
    origin: ["0","0","0"], translation: ["20","0","2"], rotation: [[0,-1,0],[1,0,0],[0,0,1]]
  } }]
}))
const panel = projectOccurrence(parseDraft(serializeDraft(draft)), "top")
console.log(panel.holes[0].key, panel.holes[0].world.center, panel.holes[0].world.majorAxis)
console.log(panel.graphics[0].local.layer, panel.graphics[0].world[0])
JS
```

Expected output in nanometres, with a dimensionless direction vector.

```text
panel:cover:top:hole:vent [ 17000000, 5000000, 2000000 ] [ -1, 0, 0 ]
B.Mask [ 19000000, 10000000, 2000000 ]
```

## Data contract

- Pass JSON text or UTF-8 bytes to `parseDraft`. Invalid inputs throw before
  returning a draft. Records are closed, keys must be unique and JSON numbers
  must be plain safe integer tokens. Use decimal **strings** for all mm values,
  with at most six fractional places. Normalized lengths are signed safe integer
  nm. Thickness, diameters and sizes must be positive.
- Supply the fields above. Only `occurrences` may be omitted at the top level.
  Design and occurrence IDs have up to 20 characters, feature IDs up to 32.
  Start with a lowercase ASCII letter and continue with lowercase letters,
  digits or hyphens. Occurrence IDs must be unique. Holes and graphics share
  a single feature ID namespace. Keep IDs unchanged when moving features.
- `serializeDraft(draft)` returns compact JSON with decimal mm strings, explicit
  occurrence arrays and rotation matrices for located copies. Declarations
  sort by ASCII ID. Ring start and winding are preserved. Pass the deeply
  frozen result of `parseDraft` to both consumer functions. To edit, change a
  decoded copy of the serialized JSON and parse the new text again.
- The outline runs from top left to bottom right in top view, X right and Y
  down. Both corners are inclusive. A round non-plated through hole uses
  `{"id":"pin","kind":"round","center":["2","5"],"diameter":"1"}`.
  A slot uses unequal overall X and Y sizes before rotation. Its major axis
  starts along the larger positive axis and turns clockwise by 0, 90, 180 or
  270 degrees. The normalized `angle` uses microdegrees. The full rotated
  hole must fit, with odd nm extents checked by doubling distances.
- Each graphic is one closed, filled straight polygon. Use F.Cu, B.Cu,
  F.Mask, B.Mask, F.SilkS or B.SilkS. Copper is unassigned. Electrical fields
  are rejected. Mask polygons describe windows and never create drills.
  The last point connects to the first. An optional single repeat of the
  first point is removed. Either winding works. All other vertices must be
  distinct and inside the rectangle. Zero area, backtracking, self-contact
  and crossing fail. Separate features can overlap.
- `projectOccurrence(draft, id)` looks up one declared copy. Its design must
  match. Keys include design, occurrence, feature kind and feature ID.
  Each feature keeps its frozen `local` record. Omit `transform` for an
  unlocated copy. Its projected outline and each feature's `world` are null.
  Unknown IDs throw. Located copies follow the [assembly transform](../../docs/project-format.md#ports-and-assembly)
  with identity rotation by default and determinant +1 signed permutations.
  World points are `rotation × (local − origin) + translation`. Rear Z is
  zero and front Z is nominal thickness. Artwork uses the corresponding
  surface with unchanged local XY. Hole `world.center` and `frontCenter`
  give the rear and front endpoints. `majorAxis` is the rotated unit vector
  for slots and null for circles.

## Work limits

Check 256 KiB before JSON parsing. The shared reader limits nesting to 24.
Allow 64 holes, 64 graphics and 64 occurrences. A ring takes 3–64 distinct
vertices plus at most one closing repeat. Check the 512 normalized vertex
budget before any pairwise work. For ring lengths n, the sum of n(n−3)/2
nonadjacent edge pairs is at most 512 × 61 / 2 = 15,616. Exact BigInt
predicates run within each ring. Two opposite corners suffice for overflow
checks per signed permutation. Projecting one copy transforms at most 8
corners, 128 hole endpoints and 512 artwork points. These limits apply only
to this draft.

## Remaining integration for #67 and #68

A production format needs versioned schema and reader support, resource
origins and revisions, and a mechanical design path through composition
and assembly independent of electrical component and net requirements.
Portable views, selection mappings and viewers need explicit feature and
occurrence support. Authoring and generation need separate decisions for
unassigned copper contact, clearances, mask polarity and expansion, layer
mapping, drill and slot output, and native identity and readback checks.
No boolean operations, connectivity, fit checks, native output, DRC or
fabrication evidence are provided here. Existing electrical caps still apply.

Run `node --test packages/panel-draft/index.test.ts` for the synthetic tests.
