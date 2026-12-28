# Which file should I open?

| Input | Consumer | Boundary |
| --- | --- | --- |
| Circuit JSON with string version `"1"` | Circuit reader and compiler | Up to 256 KiB. Passive resistors, capacitors and test points. Assign every terminal exactly once. |
| Layout with numeric version 1 | Board generator | Decimal millimetre strings. Local synthetic modules only. |
| Drawing JSON with numeric version 1 | Viewer Open JSON | Up to 1 MiB. Ordered display points in 640 by 400 units. |
| KiCad PCB | Copper Open PCB and 3D Open PCB | Separate projections. Copper accepts up to 4 MiB. |
| KiCad project, schematic, symbols, footprints and library tables | KiCad adapter | Supply a map of authorized resources. Unsupported constructs can limit the projection. |
| XML netlist E and ERC or DRC JSON v1 | Report readers | Importing an existing report does not run the CLI. |

PCB and footprint version tokens are 20240108, 20241229 and 20260206.
Schematic tokens are 20231120, 20250114 and 20260306. Import retains
original bytes. Arbitrary round-trip editing, CAM import and loading
arbitrary model paths are outside this exercise.
