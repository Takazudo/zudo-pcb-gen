# Synthetic native controls

Run these from the checkout root with Node 24.22.3. Record the commit separately.

```sh
node --test packages/kicad/*.test.ts
node packages/board-generator/verify-native.ts --describe
```

The tests replace only the child process in an isolated Node test process.
They exercise the real file, parser and validation paths. Description mode
generates five input records without launching KiCad. Both leave native
qualification **NOT RUN**.

For the separate native follow-up, independently authorize an official
10.0.6 or 10.0.9 installation and confirm its absolute executable path first.
Run the following only if that path is the one resolved by the shell.

```sh
kicad-cli version
node packages/board-generator/verify-native.ts "$(command -v kicad-cli)"
```

Read stdout as one JSON object per line. Each case includes the OS,
generation evidence, schematic and resource hashes, and actual test PCB
hash. The trace records the short 10.0.x version, matching release build
from the about output, command arguments, exits or signals, and ERC/DRC
report states. A null value means unavailable. Failure stages distinguish
preparation, inspection and final assertions. Never treat an unverified
file as evidence, even if the process left a complete-looking report.
Only successful inspections return artifact hashes, ignored rules and
finding IDs. Executable paths, temporary roots, stderr and raw about text
stay out of the records.

Each case regenerates its inputs, uses a new disposable project and profile,
and runs sequentially without fallback. Commands have a 180 second timeout
and 4 MiB output buffer limit per stream. Captured files must be regular,
nonempty and at most 16 MiB each. An unexpected exit, signal, timeout or
invalid report fails that case and the next case still runs. SIGINT or
SIGTERM cancels the suite. Require exit zero, five passed cases and the
summary “All five native checks completed” for native success. All five
cases must use the same short release and full build, including any build
suffix. A change in either leaves each case result intact and allows later
cases to run. The summary then reports `buildDrift: true` and the process
exits nonzero, even when all five cases passed individually.

All cases require clean ERC, expected netlist terminals, values and
footprints, no terminal differences and complete SVG export. Divider,
parallel and incremental require clean DRC exit 0. Missing-via needs
normal DRC exit 5 with an unexcluded unconnected_items finding on an OUT
trace in unconnected_items. Wrong-value needs normal DRC exit 5 with an
unexcluded footprint_symbol_mismatch on R1 in schematic_parity.
Incremental and wrong-value intentionally have identical PCB bytes
and different schematics.

The [10.0.6 record](https://github.com/Takazudo/zudo-pcb-gen/issues/3#issuecomment-8113629057)
and [Linux 10.0.9+1 record](https://github.com/Takazudo/zudo-pcb-gen/pull/27#issuecomment-8137198062)
describe earlier five-case successes. In the [macOS 10.0.0 observation](https://github.com/Takazudo/zudo-pcb-gen/issues/39)
the three clean cases passed and both fault DRC invocations aborted with
SIGABRT. The cause remains unknown. Portable injection checks how the
runner handles this outcome. It cannot establish a macOS fix or native
acceptance on another revision.
