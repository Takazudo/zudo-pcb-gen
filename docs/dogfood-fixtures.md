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
finding does not fail the run. A `note` marks a request that stays open by
agreement, so a correct fix leaves that line as it is. Exit 1 means that the run itself broke.

| Finding | Recipe in `packages/project/dogfood-examples.ts` |
| --- | --- |
| #82 messages | `mistakes`, one change each to a valid project |
| #83 board, sheet and parts | `separateBoards`, one circuit, board and sheet per ID |
| #84 labels in the PCB view | `separateBoards`, looks for drawn references or values |
| #85 warnings | `cautions`, valid boards with one questionable item and the matching request |
| #86 supply names | `supplyNames`, display names on the unchanged net ID |

The neighboring test covers only what stays true after a fix. Move a case
into a regression test with the pull request that resolves it.

## Agreed behavior

Each fix has its own pull request.

- #83, resolved: the initial board and every board change open a sheet of that
  board. An explicit `sheet`, an initial selection and a manual sheet choice
  come first, see [viewer options](viewer-api.md). Parts lists the selected
  board first and sorts by reference. The regression test is
  `packages/viewer/board-sheet.test.ts`. The board list follows
  `boards` in `zpg.json`.
- #85, resolved: near copper, loose copper and a via in a pad are warnings that
  the author asks for in [settings.notices](project-format.md#copper-notices).
  There is no default distance. The regression test is
  `packages/project/notices.test.ts`.
- #86, resolved: existing names keep their exact output. A leading digit or
  sign is accepted and generated files use the same spelling. Net IDs stay
  strict. The regression test is `packages/project/supply-names.test.ts`.

## Source note for #82

The circuit reader and the board generator already return a `remedy`.
`ProjectError` in `packages/project/check.ts` keeps only message and code,
so the existing hint is lost before it reaches the author.
