# zudo-pcb-gen

Inspect a circuit in the browser, follow a signal from a schematic pin to a
board pad, and check whether the copper connects. The viewer leaves your
source files unchanged.
The repository also includes tools for generating and checking small
synthetic KiCad projects from versioned JSON.

## Watch a local project

[Create a project from local packages](docs/getting-started.md) to edit
circuit and board JSON, inspect changes in the browser and build a static
site or single offline document. The starter uses synthetic data.

## Open the browser viewer

From the repository root, use Node 24.22.3, npm 11 and Python 3.
The built-in example needs no project files or KiCad installation.

```sh
npm ci --ignore-scripts
node apps/viewer/build.mjs
python3 -m http.server 3000 --bind 127.0.0.1 --directory apps/viewer/dist
```

Open [the viewer](http://localhost:3000/) or [the single-file build](http://localhost:3000/offline.html).
Both run on localhost. Select a net on **Board**, press **2** for
**Schematic**, then **1** to return. The same net stays selected.

| To inspect | Where to start |
| --- | --- |
| A drawing snapshot | **Open JSON** reads the [viewer drawing format](apps/viewer/README.md). Circuit authoring JSON uses a different schema. |
| Schematic pins and board pads | **Application menu → Open circuit files…** takes circuit v1 JSON and its generated board, or a single KiCad sheet, board and matching same-revision netlist export. See [structured inspection](apps/viewer/README.md#structured-inspection). |
| Physical copper paths | Press **C** and choose **Open PCB**. [Trace a path and simulate a cut](docs/workflow/inspect.md) without writing the board. The guide lines on **Board** show logical connections only. |
| A board in 3D | Press **3** and choose **Open PCB** separately. The [illustrative preview](packages/scene/README.md) uses placeholders for missing models and cannot verify mechanical fit. |

The browser reads a snapshot of each selected file. Reopen the file after
an external edit. Copper and 3D each have their own file selection.

## Try the synthetic workflow

Run `node docs/workflow/examples.mjs` to generate two examples in a fresh
temporary directory, re-import them and check their terminal and copper
connections. The [field guide](docs/workflow/start.md) walks through
inspection and a [source edit](docs/workflow/author.md). See the
[circuit schema](packages/circuit/README.md) and
[board generator](packages/board-generator/README.md) for supported inputs.

In **Copper → Route RC**, you can preview and accept a route in memory.
Undo and redo apply only to bends before acceptance. Reopening **Route RC**
resets the example. The [router](packages/router/README.md) supports a limited set of
generated layouts. Imported boards remain inspection-only. General routing,
persistent editing and save conflict handling are outside the current workflow.

## Read-only desktop experiment

In the [Tauri v2 host](apps/desktop/README.md), **Open folder** watches
one `drawing.json`. An incomplete save leaves the last valid drawing visible
with a stale indicator. Watching covers the Board and Schematic drawing
views only. It does not reload a KiCad project, Copper or 3D.

A [locally signed macOS debug build](https://github.com/Takazudo/zudo-pcb-gen/issues/5#issuecomment-8140085965)
passed synthetic tests for folder selection, invalid saves and repair,
atomic replacements, rapid saves, project switching, focus and unchanged
source bytes. This result supersedes the pending macOS status in the
earlier feature matrix.
Packaged Linux UI, release signing and notarization remain unverified.

## Verify the software

After installing dependencies, run the following from a clean checkout.
Set `CHROME_BIN` to your local Chrome or Chromium executable.

```sh
CHROME_BIN="$(command -v chromium)" npm run verify
```

This checks types, source and fixture boundaries, package tests, both built
viewer routes and the ZFB test host. The root `npm run build` and
`npm run package` commands target that nonvisual host. Desktop tests and
native KiCad runs are separate.

The [synthetic qualification report](docs/qualification.md) and
[feature matrix](docs/parity.md) describe the tested subsets and historical
native runs. General KiCad parity, real hardware operation, vendor acceptance
and manufacturing readiness remain unverified.

[Project tracker](https://github.com/Takazudo/zudo-pcb-gen/issues/1) ·
[Architecture](docs/architecture.md) · [Fixture policy](docs/fixtures.md) ·
[Dependency evaluation](docs/dependencies.md)
