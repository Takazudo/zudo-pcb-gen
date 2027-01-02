# Create a ZPG project

Use Node 24.22.3 and npm 11. Choose a new project name under an
existing directory. Creation refuses existing targets, even empty ones.

## Install from npm after publication

The first release candidate is 0.1.0. Check the registry before using
these commands. A successful local rehearsal does not prove publication.

```sh
npm create @takazudo/zudo-pcb-gen@0.1.0 demo
cd demo
npm install
npm run validate
npm run build
npm run dev
```

Stop dev with Ctrl+C. Commit package-lock.json and use `npm ci` on the
next install. For a two-board assembly use
`npm create @takazudo/zudo-pcb-gen@0.1.0 stack -- --two-board` in the
parent directory. To select the current release at creation time, use
`npm create @takazudo/zudo-pcb-gen@latest demo`. The initializer writes
its own exact version for both the CLI and viewer. Keep the versions
together on updates. Set aside the previous dist when changing generators.

For a document embed, import `stagePage` from
`@takazudo/zudo-pcb-viewer/stage` in your build script. Write the returned
HTML beside the viewer files as described in [embedding](embedding.md).
Use a separate directory or remove your own extra HTML before the next
build. The CLI protects modified output directories.

## Prepare private offline packages

In the repository root run the following. The second command prints a new
scratch directory containing the CLI, initializer and viewer archives.

```sh
npm ci --ignore-scripts
packages="$(node tools/pack-project.mjs)"
echo "$packages"
```

Keep those three archives together. You can move them to a computer without
this checkout and set `packages` to the absolute path of that directory.
For a durable project keep the archives at a stable location before creating
the project. Relative paths to them become part of its dependency lock.

## Start outside the checkout

```sh
mkdir "$packages/consumer"
cd "$packages/consumer"
printf '%s\n' '{"private":true}' > package.json
npm install --offline --ignore-scripts "$packages/takazudo-create-zudo-pcb-gen-0.0.0.tgz"
node_modules/.bin/create-zudo-pcb-gen demo --packages "$packages"
cd demo
npm install --offline --ignore-scripts
npm run validate
npm run dev
```

The initializer requires a new target under an existing real directory.
For two boards, run the same initializer from the consumer directory with
`stack --packages "$packages" --two-board` instead of the demo arguments.
Keep package-lock.json and subsequently run `npm ci --offline --ignore-scripts`.
No npm service, compiler checkout or KiCad installation is needed to use the
archives. Rebuild the archives and update the lock together when upgrading.

Open the printed loopback URL. Use `npm run dev -- --port 0` for a free port.
The server exposes only the viewer, its stylesheet and module, a current
portable view at `/view.json`, and revision events at `/events`. Keep it local.
There is no file browser or write endpoint. The host reads zpg.json and
its declared regular resources only. The manifest and authoring resources
are limited to 256 KiB each. Version 3 inspection resources have a separate
8 MiB per-file and 24 MiB combined budget. Links are refused.
Restart dev if you replace the project root itself.

## Make two edits

1. Select the right pad of R1. In circuits/divider.json set the value of
   `upper` from `10k` to `33k`. Confirm the new value in the inspector.
   Keep the ID. The middle net's ID is `middle` and its label is OUT.
2. In boards/front/board.json find the placement for `upper`. Change its
   `at` from `["117","71"]` to `["117","74"]`. Leave all tracks and vias
   unchanged. Open Copper and choose IN, OUT and GND in turn. Their pad
   group counts change from 1/1/1 to 2/2/1. Restore Y to "71" to reconnect.

Save resources first and the manifest last for batches. A valid intermediate
edit can appear. A bad save marks the open viewer stale until a valid revision
arrives. A different product ID starts a fresh view, even if IDs overlap.
The [project format](project-format.md) describes optional schematic pages,
unassigned parts and assembly. See the generated README and schemas directory
for editor hints. Validate cross-file references with the CLI.

## Inspect an unfinished circuit

In a fresh divider demo, change zpg.json to numeric version `2`, remove
the block's board field and set boards to `[]`. In circuits/divider.json
set version to the string `"2"`. Remove the `input` testpoint component
and its terminal from `supply`, keeping the `upper` terminal. Add
`"status":"unresolved"` to that net. In Checks select the unresolved
entry to inspect the known pin on the schematic.

Normal validation reports incomplete and build succeeds. Strict validation
exits 2. Removing the marker alone makes the source invalid and exits 1.
Restore the component and terminal together with removing the marker to
resolve the net. The block remains logical only. See the
[version and migration rules](project-format.md#logical-authoring-in-project-2).

## Check and build

```sh
npm run --silent validate -- --json
npm run validate -- --strict
npm run build
python3 -m http.server 3000 --bind 127.0.0.1 --directory dist
```

Validation exits 1 on unreadable or invalid data. Valid work in progress
remains inspectable and buildable. Strict mode exits 2 for disconnected
copper, missing assignments or incomplete assembly. Optional model warnings
and native checks marked `not-run` are separate. A correspondence match
does not prove continuity or clearance. Ask for warnings about near copper,
loose copper and vias in pads with
[copper notices](project-format.md#copper-notices).

Inspect the site at `http://127.0.0.1:3000/` after stopping dev. Copy the
whole dist directory for a static HTTP site under any path. Its assets.json
records the revision, byte counts and SHA-256 hashes. Keep the notice.
The stand-alone offline.html contains the same validated data, styles and
module. Test opening a local file separately on the intended browser because
file-scheme policies vary. The public view includes display labels, values,
geometry, illustrative proxies and diagnostic summaries. Review these
before sharing. No author files, native reports or server are needed.

A failed build leaves the previous site at its old revision. Only a complete,
unmodified CLI output may be replaced. Move unrelated or manually changed
output aside first. Serialize builds in a project. A forced process kill
during a swap may leave a .zpg-build-* recovery directory. Inspect its
prior and next directories before choosing which copy to keep.

## What the installed CLI produces today

The installed `zpg` supports `validate`, `dev` and `build`. **KiCad project
export is unavailable.** Validation checks the declared inputs and reports
board correspondence, connectivity groups and incomplete work. Both valid
and incomplete projects exit 0 in normal mode. An unknown command exits 1.
Without `--json` it prints usage. With `--json` it returns an invalid
report. No command runs native checks.

`dev` serves a portable view. `build` puts six files in `dist` alongside
`assets.json` — `index.html`, `offline.html`, `mount.js`, `viewer.css`,
`view.json` and `LICENSE.zfb.txt`. The revision identifies the author input
snapshot. The asset hashes cover the viewer files. Neither supplies the
private generator receipt that binds a board's projected circuit, compiled
resources, project selection and resolved layout to its PCB hash.

A future writer would need separate authorization and independent review.
It would need to recheck the exact current author inputs, protect source
files and installed resources, and commit a complete set to a genuinely
new target with interruption recovery. Replacing an owned site in `dist`
doesn't establish those guarantees. Each design would need its own PCB,
schematic, project, symbol library, both library tables and all referenced
footprint modules, even when filenames repeat across designs. Updates would
also require immutable lineage from the independently retained last accepted
receipt, matching prior circuit and layout, and verification of the actual
prior PCB bytes. A successful viewer build cannot establish board readiness.

## Repeat the package checks

From the checkout, set CHROME_BIN to the actual executable. The root
`npm run verify` includes a bounded consumer smoke and keeps the original
nonvisual Foundation build. Run these for the larger external consumer suite.

```sh
CHROME_BIN="$(command -v chromium)" VIEWER_SHOTS=1 node tools/verify-project.mjs
VIEWER_WEBKIT=1 VIEWER_SHOTS=1 node tools/verify-project.mjs
```

The WebKit command requires the matching Playwright browser and libraries.
The verifier reports file-scheme results separately. On a host where
navigation to files is prohibited, set ZPG_NO_FILE=1 to mark it NOT RUN.


## Rehearse the three-package release

Run in a clean checkout after `npm ci --ignore-scripts`. Use a fresh
destination outside the repository. The packer compares npm dry-run and
actual inventories and the extracted bytes of every file. Its JSON report
includes the manifests, package SHA-256, sha512 integrity and per-file
digests. GNU tar is required.

```sh
scratch="$(mktemp -d)"
node tools/pack-release.mjs "$scratch/candidates" > "$scratch/inventory.json"
node tools/verify-release.mjs
```

The verifier compares two fresh packs, serves only those three archives
and their metadata on loopback, then exercises creation, dependency locks,
removal, reinstall, validation, build, dev and exported APIs. Neither tool
publishes. Retain the source SHA and inventory with the release review.

For the first release, review the viewer, CLI and initializer in that
order. Serialize publication under one operator on the reviewed main SHA.
Verify the registry owner, approval and pending runs before each step.
Check the downloaded package bytes, latest tag, dependency pins and
integrity before continuing. On interruption, reconcile the registry and
pending actions first. Resume only missing packages. Stop on conflicting
bytes or ownership and review a new patch version for corrections.
Finally repeat the npm commands with an empty cache against the public
registry and check both the static viewer and the offline page.
