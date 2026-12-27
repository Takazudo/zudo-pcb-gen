# Schematic to board

[Issue #3](https://github.com/Takazudo/zudo-pcb-gen/issues/3) ·
[Circuit v1](../circuit/README.md) · [Compiler](../compiler/README.md) ·
[Native adapter](../kicad/README.md)

The browser entry [index.ts](index.ts) accepts the same author bytes as the
compiler plus a typed [layout](layout.ts). It compiles the schematic, resolves
its project-local footprint modules with the KiCad adapter, and assigns each
numbered pad from the normalized schematic connections. A second import
checks terminal assignments and pad centres. This check shares code with the
generator. Independent native qualification below is required.

## Try a synthetic project

From the repository root with Node 24, generate the divider and change its
upper resistor. Switch the example to `parallel` and the component to `bleed`
for the parallel RC pair. [examples.ts](examples.ts) supplies the explicit
placement and copper for each circuit. The example writes nothing.

```js
import { request } from "./packages/contracts/index.ts";
import { generateBoard, updateBoard } from "./packages/board-generator/index.ts";
import { example } from "./packages/board-generator/examples.ts";

const { ticket, circuit, layout } = example("divider");
const first = await generateBoard(ticket, circuit, layout);
if (!first.ok) throw Error(JSON.stringify(first.diagnostics));
const { pcb, receipt } = first.snapshot.data;
const author = JSON.parse(circuit.toString());
author.components.find(c => c.id === "upper").value = "33k";
const encode = text => new TextEncoder().encode(text);
const next = await updateBoard(request(ticket.project, 1, 1),
  encode(JSON.stringify(author)), { circuit, layout, pcb: encode(pcb.text), receipt });
if (!next.ok) throw Error(JSON.stringify(next.diagnostics));
console.log(next.snapshot.data.pcb.evidence, next.diagnostics);
```

A successful snapshot includes the compiler outputs, resolved layout, native
board projection, UUID map and PCB text. Keep `compilation.files` and `pcb`
together with their relative names in a new staging directory. The adapter
and generator have no filesystem access. Keep the circuit bytes and layout
separate from the generated tree. Input revisions bind the circuit, compiled
resources, project selection and JSON serialization of the layout. For an
update they also bind the prior board hash and accepted input manifest.
Reordering declarations preserves PCB bytes and can change input hashes.

## Supported scope

- Use exact decimal mm strings with up to six fractional digits. Positions are
  top view, x right, y down, from the source origin. Supply a rectangular
  outline, positive nominal total thickness and copper order F.Cu, B.Cu.
  This describes layer order and board thickness only. No materials,
  dielectric model, impedance rules or manufacturing tolerances are inferred.
- Give each component ID one front anchor and clockwise rotation of 0, 90,
  180 or 270 degrees. KiCad angles have the opposite sign. The adapter
  checks local-to-board transforms in integer nm. Pad and component envelopes
  must be strictly inside the outline and separate between components.
- Use the compiler's exact bundled `ZudoSynthetic` members. External, missing
  or incompatible links fail. Logical pins have one assignment each.
  Intentional opens and NC flags are unsupported in circuit v1. An ordinary
  named net has no special disconnect semantics. The internal binding check
  retains multiple physical pads for one pin only with distinct module
  UUIDs. The current catalog has one physical pad per pin.
- Supply manual nonzero orthogonal segments and through vias by stable
  lowercase IDs and logical net IDs. Empty arrays produce an unrouted board.
  At most 1,024 conductors are accepted. Conservative envelope checks can
  reject close features. They do not check connection completeness, rules,
  silk, text, packaging, courtyard fit or assembly. There is no autorouter.

## Updating a generated board

When accepting a snapshot, persist its JSON-serializable `data.receipt`
independently of the editable inputs. The host must retain the trusted
receipt for the last accepted version and only advance it on acceptance.
It records the revision, input inventory and output hash. It cannot
authenticate a caller who replaces both the receipt and the inputs.
Never reconstruct the receipt from a later read. An older export with no
receipt requires a separately reviewed fresh generation.

Supply the receipt, prior circuit, resolved layout and **actual prior PCB
bytes**. Before replay the generator checks the inventory manifest, exact
circuit bytes and serialized layout. Different logical pin identities can
produce identical PCB bytes. Replay checks the resources against the
accepted inventory and verifies the PCB hash. Each update exposes the
immediate accepted `previousRevision` and binds its manifest as `prior-input`,
including prior updates through that digest. A fresh export has a null
`previousRevision`. A native resave, new graphic, hand-edited track
or unknown expression stops the update. Keep the original and reconcile
work in the author layout. The API never edits a native file in place.

Surviving placements, outline, layer order, thickness and all manual copper
carry forward. A fourth argument supplies placements for added components.
Removing an unrouted component drops its placement. A change to a routed
net's terminal IDs, pad mapping or footprint member stops the update.
References, values and net labels can change. Numeric net codes may change
when nets are added or removed. Native UUIDs depend on project and stable
IDs. Never recycle an ID. Check request currency on success and failure,
keep the last valid snapshot stale on failure and compare current inputs
before any host save. Use fresh generation with an explicitly reviewed
layout to change existing placement or copper.

## Verification

```sh
node --test packages/board-generator/*.test.ts
node packages/board-generator/verify-native.ts --describe
```

The second command prepares all five cases in memory and prints exact file
digests. It does not run KiCad. On a separate authorized host, verify the
provenance of an installed KiCad 10.0.x CLI and run from the exact checkout.

```sh
node packages/board-generator/verify-native.ts "$VERIFIED_KICAD_CLI"
```

The [native harness](verify-native.ts) uses the adapter's isolated profile,
fresh project copies, all-severity ERC and DRC with schematic parity, native
netlist export and SVG. Require a clean exit and the five-case completion
message. Record the Git revision, CLI version, flags, artifact hashes,
statuses, findings and ignored checks. Compare the divider's seven terminals
and the RC pair's four with the independent lists. Both boards and the
matched 33k update must pass with no findings. Removing the lower divider via
must produce exit 5 with an affected OUT trace in `unconnected_items`.
Changing only the board value must produce exit 5 with R1 in
`schematic_parity`. The last PCB bytes equal the matched update. Only its
schematic differs. A partial run provides no qualification. See the
[native protocol](../../docs/parity.md) for acceptance limits. These
examples and checks provide no production or manufacturing approval.
