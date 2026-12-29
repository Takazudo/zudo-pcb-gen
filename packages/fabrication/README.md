# Synthetic fabrication inspection

This opt-in Node harness accepts only the repository divider and parallel
RC recipes. It creates local, nonproduction evidence. It has no ordering,
network, approval or arbitrary board interface. Do not upload its outputs.

## Reproduce

Use Node 24, the locked dependencies and an independently authorized
[KiCad 10.0.x CLI](https://docs.kicad.org/10.0/en/cli/cli.html). Choose
a new directory outside the checkout. The normal test suite requires no CLI.

```sh
node --test packages/router/*.test.ts packages/fabrication/*.test.ts
out="$(mktemp -d)"
node packages/fabrication/verify-native.ts "$VERIFIED_KICAD_CLI" "$out/run"
```

Require exit zero, both detached receipt lines and the completion line.
The harness also tries to issue fresh receipts after changing the evidence
in memory. Expect 23 rejected divider cases and 19 rejected RC cases.
These include separate changes to each producer annotation and a changed
netlist or SVG with a recalculated native output hash.
Keep the receipt lines separately from the output. Discard partial evidence
after interruption. Native output includes timestamps and scratch paths,
so compare measured properties across runs. Each package has its own
manifest with exact byte counts and SHA-256 hashes. Keep it local.

[Recipes](recipes.ts) rebuild the divider's missing path through two vias
with an explicit stroke, preserving three segments. The RC board starts
empty and routes automatically. The adapter runs isolated ERC, DRC with
parity, independent netlist extraction and SVG generation. No refill is
requested. Check `native.json` for tool versions, flags, hashes, ignored
checks and exit statuses. Inspect default rule exclusions individually.
The paths, terminal names, component values and footprints must agree.
Runtime failures, incomplete reports and nonempty findings stop the run.

| Check | Expected observation | Limit |
| --- | --- | --- |
| Divider, economic assembly | 46 × 36 mm, seven pads, six segments, two via drills, two resistor placements | Three test pads explicitly excluded |
| Parallel RC, bare PCB | 22 × 30 mm, four pads, two segments, zero drills | No assembly files required |
| Gerber X2 | Seven declared files, 4.6 metric, copper nets, flash shapes and sizes, line endpoints and widths, front mask openings, closed profile | Strict KiCad subset, top legend presence and pen width only |
| Excellon | Metric decimal, absolute, plated via tool size, position and multiplicity | No slots, mixed hole types or plating verification |
| BOM and CPL | Native front positions agree with both CSV files after filtering test pads | Origin matches plots, X right, Y up, mm, positive rotation counterclockwise. No placement offset or sourcing qualification |

The [reader](cam.ts) measures command streams independently from native
reports. It compares the edge centreline to the authored outline, avoiding
the job summary's stroke-inclusive extent. Unit tests hand-specify geometry
and damage individual outputs. The independent native negative controls
for disconnection and wrong value are documented in the
[board generator](../board-generator/README.md).

## Vendor scope

The [dated profiles](jlcpcb.ts) were checked on 2026-12-28 against JLCPCB's
[PCB capabilities](https://jlcpcb.com/capabilities/Capabilities),
[economic assembly options](https://jlcpcb.com/capabilities/pcb-assembly-capabilities),
[BOM](https://jlcpcb.com/help/article/bill-of-materials-for-pcb-assembly),
[CPL](https://jlcpcb.com/help/article/pick-place-file-for-pcb-assembly) and
[preparation guidance](https://jlcpcb.com/help/article/advice-for-bom-and-cpl-files-preparation).
Recheck the official pages before changing assumptions and increment the
version when updating the subset. No live vendor options are fetched.

Both assume a single two-layer 1 oz FR4 rectangle with a routed edge,
green mask and lead-free HASL. These are profile assumptions, not measured
material properties. The economic profile assumes five top-side assemblies.
The harness applies conservative spacing to copper envelopes and restricts
the accepted thicknesses. Review same-net spacing, mask webs, ink,
tolerances, tooling, sourcing and package-specific orientation separately.
The catalog has synthetic package names and no validated vendor part IDs.

## Integrity

[Reviewed inputs](reviewed.ts) pin raw circuit bytes and the original
layout independently from the working fixture inventory. Before native
execution the generated project file list, every input digest and the
complete route record must also match the reviewed examples. A deliberate
recipe change requires a fresh review of these pins, the imported input
manifest and sheet UUID. No native execution is allowed for changed inputs.

The package now includes the exact synthetic PCB and exported sheet.
[Evidence validation](evidence.ts) checks the file inventory, command
arguments, exit codes, version, input revision, report identities, ignored
checks and terminal assignments before writing and again from disk. It
reimports the pinned board, measures CAM geometry again and compares the
entire preflight and readback results. Gerber project metadata must match
the job GUID and finish on the same line. Additional transformations are
unsupported. BOM and CPL use exact headers, CRLF and board footprint order.
The native CSV is joined by unique reference and includes test-pad positions.

Use [verify](package.ts) with a trusted detached receipt, an independently
current context and the complete map of filename to bytes. Obtain the current
route digest from a new `prepare` run and the effective digest from
[`profileDigest(mode)`](evidence.ts). The digest covers the assumptions
and fabrication limits, plus assembly limits in economic mode.

Query the authorized binary independently for `version` and
`version --format about`. Pass the trimmed release and the second output
to [`cliBuild`](evidence.ts) to obtain the full build. For example, the
tested CLI reports release `10.0.9` and build `10.0.9+1`. ERC and DRC
must match the release. The netlist tool, Gerber job, both producer fields
in every plot and both drill annotations must match the full build.
The SVG identifies Eeschema without a version. The position CSV has no
producer tag. Unsupported banner and header formats stop inspection.

Schema 2 records the full build in both manifest and receipt. A schema 1
receipt with a complete inventory can still be checked against the
independently supplied build. Regenerate older incomplete packages.
Reconstructing current inputs or the trusted receipt from the package
defeats drift detection.
An altered artifact, stale context, failed check or missing evidence blocks
verification. Hashes cannot authenticate a replaced receipt. Success means
the synthetic inspection completed. Manufacturing approval stays blocked.

## Offline replay of detached receipts

Keep the exact three stdout lines from a completed synthetic inspection
in a trusted log outside the replaceable run directory. Obtain the release
and full producer build from an independent record of the authorized
environment. Never extract either argument from the package or the log.
Run this read-only check against a stable local copy of the two packages.

```sh
node packages/fabrication/verify-replay.ts "$run" "$trusted_stdout" "$release" "$full_build"
```

The [replay helper](replay.ts) regenerates the two reviewed routes in
memory and derives the effective profiles from current code. Divider uses
economic assembly and parallel uses bare PCB. The verifier checks the
detached receipts and complete artifacts including CAM and assembly
readback. It then removes and corrupts each file independently in memory.
Expect 22 and 18 artifacts plus a manifest each, 46 and 38 rejected changes,
`inspectionComplete: true` and `approved: false` for both. Any failure exits
nonzero. No KiCad process runs and no files are written.

This is a separate check from the writer's same-run consistency checks.
It cannot authenticate the host, trusted log or independent build record.
It does not establish a fresh native result. Foundation exercises stale
context and missing evidence with synthetic data. Complete replay requires
separately retained outputs, which stay out of the repository.
