# Inspect this project

Use Node 24.22.3 and npm 11. Keep the local tarballs at their recorded
relative paths. Run `npm install --offline --ignore-scripts` and commit the
lockfile. After that use `npm ci --offline --ignore-scripts`. Run
`npm run validate`, `npm run dev` or `npm run build`. Only dist is a site.
The viewer is read-only. Review the public labels and geometry before sharing.

## Editing the divider

Keep IDs stable. References such as R1, values and display names are labels.
Change the value of `upper` (R1) in circuits/divider.json from 10k to 33k.
Select its pad and check the updated value. The `middle` net displays OUT.
In boards/front/board.json change only the second coordinate of the
`upper` placement from "71" to "74" mm. Leave every segment and via alone.
In Copper, IN, OUT and GND should now show 2, 2 and 1 pad groups.
Use `npm run validate -- --strict` to reject incomplete local electrical checks.
External verification is never run.

Use the files in schemas/ as editor associations for zpg.json, circuits/*,
boards/*/board.json and optional assembly.json. Keep decimal mm as strings.
The project reader checks identities and geometry beyond these shape hints.
For an optional schematic page set the divider manifest's sheets to
`[{"id":"input","title":"Input stage","parts":["stage:input","stage:upper"]}]`.
Remaining parts get an automatic page. For a circuit-only divider remove
the block's board field and use an empty boards list. For two boards rerun
the initializer with a new target and trailing `--two-board`. Its two blocks
share a circuit but have separate layouts, ports, sheets and assembly pairs.
Use a new product ID for a different project. Save resources first and
zpg.json last. A valid intermediate save can appear between edits.
