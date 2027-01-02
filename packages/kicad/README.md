# KiCad inspection adapter

[Issue #8](https://github.com/Takazudo/zudo-pcb-gen/issues/8) · [native protocol](../../docs/parity.md)

Use Node 24.22.3. The root check runs the pure tests with no KiCad dependency.
From the repository root run `npm ci --ignore-scripts` then `npm run verify`
with the host Chromium executable in `CHROME_BIN`.

## Read an authorized snapshot

```ts
import { projectId, request } from "../contracts/index.ts";
import { importProject } from "./index.ts";

const ticket = request(projectId("bench"), 1, 0);
const files = new Map([["ports.kicad_pcb", new TextEncoder().encode(
  '(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal)))'
)]]);
const result = await importProject(ticket, "ports", files);
if (result.ok) {
  const { data } = result.snapshot;
  console.log(data.board?.stack, data.original("ports.kicad_pcb"));
}
console.log(result.diagnostics);
```

The browser entry accepts a root stem and a map of logical relative names to
bytes. It performs no discovery, file access or model resolution. Include
every relevant local resource in the map. The host must authorize those
resources, enforce containment and check request currency before publishing.
Run in a secure context for Web Crypto. Keep source documents, settings and
exports local. The returned object includes a function and is intended for
in-process use. Send only the required projection over a bridge.

The revision binds each name by its UTF-8 digest, exact bytes, format,
version and selected root. The parser keeps ordering, unknown expressions
and UTF-8 byte ranges. `original(name)` returns a fresh copy even for JSON.
`previewValue(bytes, uuid, next)` replaces only one quoted Value atom on
a uniquely identified root symbol or footprint. It returns new bytes for
review and re-import. No file writes, version upgrades or editing support for
arbitrary native constructs. A shared sheet edit affects all its instances.

| Input | Version tokens recognized | Projection |
| --- | --- | --- |
| Project JSON | implicit, 1, 3 | Retain settings as data. No rule evaluation or migration |
| Schematic | 20231120, 20250114, 20260306 | UUID paths, repeated hierarchical instances, symbol properties and pins, labels, junctions and wires |
| PCB, footprint | 20240108, 20241229, 20260206 | Stack, placements, pads, drills, segments, arcs, vias, zone rings, basic outline points and model references |
| Symbol library | 20231120, 20241209, 20251024 | Cached or local symbol definitions as source expressions |
| Project library tables | 7 | Match supplied KiCad symbols and footprint libraries by nickname and local URI |
| CLI outputs | netlist E, ERC/DRC v1 | Component values, terminal assignments and section-specific findings with source, position and UUID |

A footprint table resolves `Nickname:Part` by the file `Part.kicad_mod`
inside the supplied library directory. The internal name remains intact.
Missing board and sheet members produce `kicad.footprint` warnings with
the source span and object ID when available.

For an authorized library referenced above the virtual project root,
bind the exact table URI to a resource supplied in the same file map.
For example, include `Parts.pretty/Contact.kicad_mod` and use this binding.

```ts
const mapped = await importProject(ticket, "ports", files, {
  libraryAliases: [{ uri: "${KIPRJMOD}/../../Parts.pretty", target: "Parts.pretty" }],
});
```

Each binding applies to one import and one enabled KiCad table entry.
Only literal URIs starting with `${KIPRJMOD}/../` qualify. Targets must
be project-relative, nonempty footprint directories ending in `.pretty`
or symbol files ending in `.kicad_sym`. Missing members still produce
diagnostics. Unknown, duplicate and ambiguous bindings fail the import.
Bindings contribute to the snapshot revision without changing table bytes.
No parent directories are opened. Omitting the option preserves the
original lookup and diagnostics.

Version recognition covers these projections only. Missing or ambiguous
project references, external libraries and absent UUIDs limit cross-probing.
An absent object ID means selection cannot survive refresh. Resolve a
footprint path against a symbol instance by preceding the board path with
the root sheet UUID. A sheet file may occur more than once. Match an ERC
item UUID within its reported instance. Use the raw tree for inspection of
unsupported details. Flat multi-root projects, variants, alternate pad
stacks, symbol inheritance, complex curves, rule files and arbitrary external
paths are outside this subset. A successful parse does not validate the
complete native grammar. Limits include 64 MiB per document, 128 MiB per
inventory or expanded hierarchy, 4096 resources or instances and 64 sheet
levels. Use smaller projects when working with memory-constrained hosts.

Board and sheet positions are top-view integer nm. Stored back-side local
coordinates already reflect the flip. Rotate and translate once. Positive
KiCad angles become clockwise microdegrees in the shared frame. Arbitrary
rotations round computed centres to nm. Pad angle is absolute. Keep slots,
layer expressions, repeated pad numbers and individual polygon rings distinct.
Terminal comparison checks every numbered electrical pad before collapsing
identical assignments. A pad missing its expected net remains visible as
an empty assignment in `extra` even if a sibling has the correct net.
Non-plated holes and pads without copper are outside that comparison.
Never infer connectivity from bounding sizes, terminal equality or a stored
fill. The adapter reports stored data before any refill.

## Optional native verification

The Node-only `native.ts` integration harness is for independently reviewed,
trusted synthetic inputs on an isolated host. Never expose it directly to
a webview or feed it untrusted projects. An allowed file inventory alone
cannot sandbox native tools or control every path embedded in a project.
`discover()` checks conventional executable locations or host-provided
absolute directories without starting a process. The host must verify
official binary provenance. A version string alone cannot do that.

Supply a complete, disposable, single-via synthetic project with clean
ERC and DRC, a root symbol with a matching footprint, and at least one
stable trace UUID on the connection broken by removing that via. Run from
its directory. The following names illustrate the argument order.

```sh
node "$REPO/packages/kicad/verify-native.ts" "$VERIFIED_KICAD_CLI" ports J7 \
  ports.kicad_pro ports.kicad_sch ports.kicad_pcb sym-lib-table fp-lib-table \
  Local.kicad_sym Local.pretty/Contact.kicad_mod
```

The script requires all four runs to complete. It checks original bytes,
clean reports, exported netlist terminals, a disconnected conductor, a
board-only value mismatch and a matching schematic edit that restores parity.
The two faults require exit 5 and the corresponding section, rule and item.
It also checks the source files again. Keep the separate native baseline
suite as an independent gate. Never transfer private project reports into CI.

Each invocation creates a fresh staging tree, configuration, cache and empty
global library tables. The CLI must report 10.0.x and advertise the required
flags. The adapter runs schematic ERC and PCB DRC with parity, JSON,
all severities and violation exit codes. `{ refill: true }` adds
`--refill-zones` only to DRC on the staged copy. No save flag is used.
Schematic SVG and S-expression netlist exports use separate outputs.
The report reader checks the v1 fields for the requested report kind.
It requires mm, error and warning coverage and an ignored-check inventory.
It validates calendar dates and times with seconds, accepting native
zone-less timestamps as written and ISO offsets or Z without converting
them to host time. DRC finding positions, layers and comments are retained.
Record tool version, arguments, revision, ignored rules, statuses and
artifact hashes. Treat SVG as untrusted bytes. The envelope check does
not establish visual fidelity or sanitize markup.

This separate command fails on missing capabilities, malformed or partial
reports, inconsistent exits, cancellation or incomplete exports. The root
test suite covers parser and report logic only. Live native execution is
pending, including platform-specific discovery and SVG naming. No desktop,
electrical or manufacturing acceptance follows from these tests.

References include the [10.0 CLI manual](https://docs.kicad.org/10.0/en/cli/cli.html),
[schematic file versions](https://github.com/KiCad/kicad-source-mirror/blob/10.0.9/eeschema/sch_file_versions.h),
[board file versions](https://github.com/KiCad/kicad-source-mirror/blob/10.0.9/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h),
[ERC schema](https://schemas.kicad.org/erc.v1.json) and
[DRC schema](https://schemas.kicad.org/drc.v1.json).
