# Consumer finding fixtures

Synthetic recipes for the open findings #82 to #86. They derive from the
inventoried divider and contain no consumer project data.

```sh
npm ci --ignore-scripts
CHROME_BIN=/path/to/chromium node tools/dogfood-repro.mjs
```

Add `--json` for a machine-readable record. Each line gives the expected and
the observed behavior. `reproduced` means that the finding is still open and
`expected` means that it is resolved or is a control case. A reproduced
finding does not fail the run. Exit 1 means that the run itself broke.

| Finding | Recipe in `packages/project/dogfood-examples.ts` |
| --- | --- |
| #82 messages | `mistakes`, one change each to a valid project |
| #83 board, sheet and parts | `separateBoards`, one circuit, board and sheet per ID |
| #84 labels in the PCB view | `separateBoards`, counts text elements in the drawing |
| #85 warnings | `cautions`, valid boards with one questionable item |
| #86 supply names | `supplyNames`, display names on the unchanged net ID |

The neighboring test covers only what stays true after a fix. Move a case
into a regression test with the pull request that resolves it.

## Decisions needed before a fix

- #83: [viewer options](viewer-api.md) document that `sheet` defaults to the
  first sheet, so following the board changes the documented default. A sheet
  can also span boards, and a board can have no sheet of its own.
- #83: boards are sorted by ID while reading. Keeping the declared order
  changes the bytes of existing views that declare another order.
- #85: the clearance limit needs a place in the author format.
- #86: net names reach the generated KiCad files. Decide whether the name is
  written as it is or derived from the ID.
- #82: the circuit reader and the board generator already return a `remedy`.
  `ProjectError` in `packages/project/check.ts` keeps only message and code,
  so the existing hint is lost before it reaches the author.
