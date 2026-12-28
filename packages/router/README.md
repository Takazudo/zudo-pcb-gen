# Additive routing

[Issue 9](https://github.com/Takazudo/zudo-pcb-gen/issues/9) ·
[Board generation](../board-generator/README.md) · [Native inspection](../fabrication/README.md)

The browser-compatible entry takes the actual accepted circuit and PCB bytes,
layout and trusted generator receipt. It never writes back. The caller must
retain the original receipt separately, use a new request on every change
and check request currency before displaying a result. Keep the route
provenance with the candidate. The new PCB is a fresh generation and the
prior revision and output digest live in the route provenance.

From the repository root, run this example in Node 24 with `node --input-type=module`.
Only the sample loader uses the filesystem.

```js
import { request } from "./packages/contracts/index.ts";
import { example } from "./packages/board-generator/examples.ts";
import { generateBoard } from "./packages/board-generator/index.ts";
import { route } from "./packages/router/index.ts";
import { startRoute } from "./packages/router/session.ts";

const { circuit, layout, ticket } = example("parallel");
const empty = { ...layout, segments: [] };
const result = await generateBoard(ticket, circuit, empty);
if (!result.ok) throw Error(result.diagnostics[0].message);
const { pcb, receipt } = result.snapshot.data;
const previous = { circuit, layout: empty, pcb: new TextEncoder().encode(pcb.text), receipt };
const next = request(ticket.project, 1, 1);
const gesture = startRoute(next, previous, "R8.1");
gesture.add({ at: ["79", "82"] });
gesture.add({ at: ["79", "97"] });
console.log((await gesture.preview("C4.2")).incomplete);
gesture.cancel();
console.log((await route(next, previous)).provenance);
```

- Bind pointer and keyboard commands to the same explicit pad IDs and
  waypoint operations. A bend with `via: true` changes layers after arrival.
  Undo and redo affect bends only. A newer preview or edit aborts an older
  request. Cancel on Escape or invalidation. There is no viewer binding or
  commit operation in these packages.
- Automatic routing greedily joins disconnected pad groups with straight,
  single-bend and two-bend front-side paths. It checks eight offset steps
  in both directions, up to 64 joins and 1,024 attempts. No negotiated
  congestion, rip-up, optimization or guarantee of finding a feasible path.
  Manual strokes allow 32 bends, including through vias.
- Generator v1 replay rejects any native divergence, including new keepouts,
  locks or hand edits. All existing copper is fixed. Removing the added
  spans must reproduce the exact source bytes. IDs derive from the net,
  directed geometry, layer and requested dimensions. No external router
  runs. Permission to review a proposal never implies permission to save it.
- Supply every field in [rules.ts](rules.ts) as decimal millimetres. The
  returned rules apply globally in addition to the generator and native
  checks. No narrower retry is permitted. Axis-aligned envelopes use
  half-nanometre integers and can reject tight corners. Same-net track
  joins are allowed. No impedance, length, thermal or differential-pair
  model is provided. KiCad still uses the fixture project's default rules.
- Independent [contact inspection](../connectivity/README.md) includes
  isolated copper. An empty `incomplete` list alone cannot establish DRC,
  schematic parity, absence of dangling tracks or fabrication readiness.

Run `node --test packages/router/*.test.ts` for the two synthetic examples,
tamper and clearance controls, detour and gesture races.
