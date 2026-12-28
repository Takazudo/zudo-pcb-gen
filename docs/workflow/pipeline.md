# From source to a reviewable revision

1. `packages/contracts` ties a request to a project, epoch and sequence.
   `packages/circuit` reads original bytes, checks IDs and resolves pins.
   Retain immutable IDs across edits. Move endpoints in one revision.
2. `packages/compiler` produces one sheet, a default project, local symbols,
   library tables and modules. A named label joins wire stubs. An export
   can replace hand edits, so stage it in a fresh directory.
3. `packages/board-generator` uses explicit positions and conductors in
   `examples.ts`. These layouts use front placements, orthogonal tracks,
   through vias and rectangular two-layer boards. An empty route list
   leaves unrouted pads. No autorouter fills the gaps.
4. `packages/kicad` imports the supplied relative names and bytes.
   `packages/connectivity` compares assigned copper contacts with the
   matching source document. `packages/scene` builds a separate 3D preview.
   The ZFB viewer hosts these views. Node handles filesystem access in
   the examples. Pure packages have no project directory authority.
5. Before an incremental update keep the last accepted receipt independently,
   along with prior circuit, layout and actual PCB bytes. Reject drift.
   Rebuilding the receipt from edited inputs loses the comparison.
   Review new placement or routing as fresh generation.

The adapter participates in both generation and re-import. A successful
round trip can reproduce the same mistake. Compare explicit expected pins
and test a broken path. Reserve native acceptance for an independent run.
