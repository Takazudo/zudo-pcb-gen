# Integrated synthetic qualification

[Issue 6](https://github.com/Takazudo/zudo-pcb-gen/issues/6) tracks exact
test heads, independent review and integration. This run starts at
`22085c335faff77f02c236d0a1e14a1f8ced808e` on main, tree
`28a7ef284a738c9ef34480e4b2200e590c193440`, identical to the reviewed
[J change](https://github.com/Takazudo/zudo-pcb-gen/pull/27).
The [matrix](parity.md) separates implemented behavior from open gates.

The synthetic divider and parallel RC projects carry enough information to
test an accepted revision through generation, routing, re-import and visual
inspection. Their receipt, circuit and layout stay together. No native
project supplied by a user enters these tests. Nothing here authorizes
fabrication, physical use or vendor submission.

## Repeat from a clean checkout

Use Node 24.22.3 and npm 11. Run the commands in order because several
suites rebuild the same viewer directory. Check each exit status.

```sh
npm ci --ignore-scripts
node --test tests/qualification.test.mjs
node docs/workflow/examples.mjs
node packages/board-generator/verify-native.ts --describe
export CHROME_BIN="$(command -v chromium)"
export RAYON_NUM_THREADS=2 TOKIO_WORKER_THREADS=2 VIEWER_SHOTS=1
npm run verify
node packages/schematic-layout/verify-viewer.mjs
# With the matching Playwright WebKit and runtime libraries
VIEWER_WEBKIT=1 node --test packages/ui/viewer.test.ts
VIEWER_WEBKIT=1 node packages/schematic-layout/verify-viewer.mjs
```

The root build alone creates a nonvisual probe. The viewer test builds
[the application](../apps/viewer/README.md), verifies the assets and serves
the staged bytes at a localhost origin through Playwright. Test both
`/` and `/offline.html`. Direct file-scheme operation is a separate check.
The generator's `--describe` prepares five cases and prints digests without
calling KiCad.

Run the [source change](workflow/author.md) and the separate
[field guide build](workflow/README.md) in a fresh scratch host.
The two examples produce five nets, one connected pad group apiece.
The compiler-only 33k edit changes the divider schematic. Reducing the
tap limit to two fails with `circuit.max-pins`. Check the rendered
verification rows and links. The scaffold can leave unpublished agent
references as plain text. A zero-record catalog proves nothing about
parts or placement.

## What fails and where

The [integration suite](../tests/qualification.test.mjs) reads eight
files per routed example back through the KiCad adapter. It checks the
retained bytes and PCB digest, follows schematic contacts to physical
pads and back, and compares each net to a hand-written terminal list.
The divider has six tracks, seven lands and two holes. The RC example
has two tracks, four lands and no holes. Route and preflight approval
remain false even with no open nets or profile findings.

| Control | Observation and scope |
| --- | --- |
| Remove the lower divider via | R1.2 loses its path to TP3.1 while logical pairing still works. Two pad groups remain. |
| Add a plane outline, then supply stored polygon data | The outline cannot bridge the gap. The stored front polygon supplies a path through a pour. The routing checker rejects both zone cases as unsupported. No fill operation or freshness check runs. |
| Bridge the two RC tracks | Both same-net groups remain connected. The separate bounded clearance check reports the two overlapping tracks. Group counts alone cannot rule out a short. |
| Duplicate R8.1 | Two separate lands map to one pin. The isolated land creates an extra group. Assigning it to the other net rejects pairing. |
| Change only R8's board value or C4's footprint rotation | Independent synthetic position rows disagree in both cases. Pin pairing alone still succeeds. Rotation also splits SIGNAL. |
| Update the accepted RC source value | The PCB changes only at the value and the BOM follows. Replaying the old PCB with the new receipt returns `board.diverged` and no snapshot. |
| Offset drill origin or reverse Y | Board and scene coordinates give absolute Y-up hits (125, −71) and (125, −81) mm with 0.5 mm diameter. The additional check below exercises the CAM reader itself. |
| Omit model assets | The scene identifies each missing body, supplies a placeholder and warns. A separate viewer test covers missing Canvas 2D. |

### Additional drill check

This local check reuses the fabrication test's hand-authored X2 and
Excellon data without changing its source. Both hits move together.
The variants use an outline-relative origin, inverted Y and a 1 mm
X translation. Require the original two hits and a drilling-specific
failure for each variant. This command runs separately from CI.

```sh
(
  cd packages/fabrication || exit 1
  {
    cat index.test.ts
    cat <<'JS'
test("alternative drill origins", async () => {
  const { candidate } = await prepare("divider");
  const files = oracle();
  const original = files.get("divider.drl").toString();
  assert.equal(readCam(candidate, files, "10.0.9").holes, 2);
  for (const hits of ["X25Y-11\nX25Y-21", "X125Y71\nX125Y81", "X126Y-71\nX126Y-81"]) {
    const text = original.replace("X125Y-71\nX125Y-81", hits);
    assert.notEqual(text, original);
    const altered = new Map(files).set("divider.drl", Buffer.from(text));
    assert.throws(() => readCam(candidate, altered, "10.0.9"), /CAM mismatch in via drilling/);
  }
});
JS
  } | node --input-type=module-typescript
)
```

## Browser review

The [viewer suite](../packages/ui/viewer.test.ts) exercises the shell,
Copper inspector, scene and in-memory Route RC example. The
[extended schematic suite](../packages/schematic-layout/verify-viewer.mjs)
opens structured files, including a dense synthetic backplane. Review
matched captures under ignored `test-results` for both documents in each
engine. Use 390, 819, 820, 821, 822 and 1440 × 900, plus 499, 500 and 501
for routing. Use DPR 1, reduced motion, dark and en-US.

Check 32 px controls, the 6 px gap and the switch from compact panels
to a side inspector above 820 px. Check overlays near edges, nested
Escape and focus return, search, long names, empty, loading, malformed
and stale states. Confirm selection, zoom and pan survive the supported
refresh paths. Browser refresh rereads a chosen snapshot. An imported
PCB stays inspection-only. The structured projection, Copper and 3D
have different input contracts and do not automatically share a project.
Record separate visual review in the issue. No production UI changed here.

## Native evidence

- [G's recorded 10.0.6 run](https://github.com/Takazudo/zudo-pcb-gen/issues/3#issuecomment-8113629057)
  covered five generated cases, including two expected exit-5 faults.
  The [harness](../packages/board-generator/verify-native.ts) requires a
  non-excluded OUT trace in `unconnected_items` and an R1 mismatch in
  `schematic_parity` in their respective cases.
- [J's 10.0.9+1 record](https://github.com/Takazudo/zudo-pcb-gen/pull/27#issuecomment-8137198062)
  at `1f55aba49d5a7b016d85aa60a0b272ab23f2b8db` reports both synthetic
  receipts with approval false, seven plots each, 22 and 18 artifacts,
  and 23 and 19 blocked issuance attempts. Between that revision and
  the base above only viewer code, viewer tests and routing documentation
  changed. This is historical evidence. The detached files were unavailable
  in this fresh checkout for independent revalidation.
- **NOT RUN in K** — fresh native KiCad 10.0.x checks or exports, the
  original prototype suite, refill, physical testing and vendor validation.
  The local CLI reported 9.0.2. Browser projections and synthetic CAM
  controls cannot replace native reports.
- [Desktop evidence](https://github.com/Takazudo/zudo-pcb-gen/issues/5#issuecomment-8136349058)
  belongs to [draft 25](https://github.com/Takazudo/zudo-pcb-gen/pull/25)
  at `4c31ed4`. Linux temporary-directory and mocked IPC checks cover a
  drawing snapshot. Packaged macOS execution, real interaction and watch
  acceptance are **NOT RUN in K**. Keep desktop acceptance separate.
