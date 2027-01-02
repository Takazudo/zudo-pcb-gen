# Circuit JSON v1

For an unfinished logical design in Project 2, use
[Circuit 2](../../docs/project-format.md#logical-authoring-in-project-2).
Its editor schema is `circuitSchemaV2`. The project reader accepts
explicit single-terminal unresolved nets. Standalone `readCircuit` and
the compiler continue to require complete Circuit 1 input.

Start with the [divider](fixtures/divider.json) or [parallel RC](fixtures/parallel.json).
Use the [compiler](../compiler/README.md) to generate a new single sheet.
For editor integration, serialize the exported `circuitSchema` as JSON Schema
2020-12. Run `readCircuit` on the original UTF-8 bytes before using a design.
Schema validation alone cannot enforce raw JSON or cross-reference rules.

## Editing a design

Give each entity an immutable lowercase ID. IDs in the five top-level lists
share a namespace. Pin IDs are local to their symbol. A terminal refers to a
component ID and a pin ID in that component's symbol. Display references and
net names can change. A net name has up to ten characters, including
an optional leading `+` or `-`. The rest starts with an uppercase letter or
digit and continues with uppercase letters, digits or underscores, for example
`3V2`, `+12V` or `-12V`. Generated KiCad labels use the same spelling. Retain the project ID across revisions and never reuse
an ID for a different object.

1. Use string version `"1"` and a project ID that matches the request.
2. Define one or more symbols. A test point has passive pin 1. A resistor
   or unpolarized capacitor has passive pins 1 and 2. Pin numbers are strings.
3. Keep the logical footprint `id` when changing its `libraryId`. Each pin
   maps to the pad of the same number. The reader checks declarations.
   Compilation also checks the [supported library members](../compiler/README.md#footprint-resolution).
   Select `ZudoSynthetic` members explicitly for standalone examples.
4. Associate a unique numbered reference, value, symbol and footprint with
   each component. Use TP, R and C respectively. For example, change the
   divider's upper resistor value to `"47k"` and keep its ID `"upper"`.
5. Put every terminal on exactly one net. Each named net needs two or more
   distinct terminals. Connecting both pins of a passive to one net fails.
   For a rewire, move the endpoint between lists in one revision.
6. Supply `constraints`, optionally empty. One `maxPins` rule per net can
   cap its terminal count. Reducing the divider's tap limit to 2 produces
   `circuit.max-pins` because OUT has three terminals.

Unknown fields, duplicate keys including escaped equivalents, implicit
connections, intentional opens, buses and alternate pin types fail. Only
`maxPins` is numeric. Use a plain decimal integer from 2 to 64. The input
limit is 256 KiB and each top-level collection holds at most 32 entries.
See [schema.ts](schema.ts) for exact patterns and lengths.

## Reader contract

`await readCircuit(request, bytes, sourceId)` uses Web Crypto in a secure
browser context or Node 24. Callers provide a logical source ID or accept
`circuit.json`. On success the snapshot includes a normalized, sorted model
and `connections` with stable terminal IDs and resolved pin numbers. Use the
original document for edits. The derived connections are outside the author
schema. On failure, keep the previous valid snapshot stale and present the
first diagnostic, including its remedy. Syntax token offsets count UTF-16
code units. Check the request again before publishing either outcome.
