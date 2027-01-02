# Browser viewer v1

The same browser ESM renders a read-only Fullset project and an embedded
inspector. It accepts [View 1 and View 2](project-format.md). Compile
synthetic fixtures or authorized project sources upstream. Loading a project
never opens a picker, reads local source files or offers Route RC.

## Stage a package

With Node 24.22.3 and npm 11, run these commands from the checkout.

```sh
npm ci --ignore-scripts
node tools/pack-viewer.mjs
node apps/viewer/build.mjs --fixture divider "$(mktemp -d)/site"
```

The pack command prints a fresh staging directory. An optional first argument
names a new directory instead. Existing destinations fail closed. A temporary
ZFB root uses the site's page template, config and pinned client bundler.
The private staging package has version 0.0.0 and no runtime dependencies.
There is no publish step. Its entire inventory follows.

| File | Consumer |
| --- | --- |
| package.json | Package exports for local assembly |
| assets.json | Version 1, `assets[relativeName] = {bytes, sha256}` for the following five UTF-8 files |
| mount.js | Browser ESM, exported as `@takazudo/zudo-pcb-viewer/mount` |
| viewer.css | Scoped stylesheet exported as `@takazudo/zudo-pcb-viewer/viewer.css` |
| LICENSE.zfb.txt | Retain with staged assets. Both templates also carry the notice. |
| index.html | Fullset page with relative module, CSS and JSON references |
| offline.html | Single-file template with that exact module and CSS inline. Insert data before distribution. |

The index is also exported as `@takazudo/zudo-pcb-viewer/assets.json`.
Review byte changes before updating the Linux inventory assertions in
`packages/viewer/browser.test.ts` and `packages/ui/assets.ts`. The two
builds share source. The manual site's extra file tools, example and Tauri
drawing bridge stay in the no-argument `node apps/viewer/build.mjs` build.
That build still writes its SPA and offline page to `apps/viewer/dist`.
The fixture switch accepts `divider` or `two-board` and requires a separate
new directory. Serve the generated directory over localhost.

## Mount and update

Load viewer.css once in the host. Resolve the package exports in a bundler,
or use the staged relative paths in a plain browser module.

```html
<link rel="stylesheet" href="./viewer.css">
<div id="example"></div>
<script type="module">
  import { mount } from "./mount.js";
  const viewer = mount(document.querySelector("#example"), {
    src: "./view.json", board: "board:front", view: "pcb",
    selected: "stage:upper", allowedViews: ["pcb","schematic","copper","parts"],
    interaction: { pan: true, zoom: true, select: true, path: true },
    theme: "dark", height: 560, load: "visible"
  });
  // viewer.update(nextView) accepts a complete replacement snapshot.
  // viewer.dispose() releases this instance and leaves host siblings intact.
</script>
```

| Option | Contract |
| --- | --- |
| data, src | Supply exactly one. A ViewV1 or ViewV2 object or a URL to its JSON. Both pass through readView, including already validated objects. |
| board | Prefer `instance:panel` or `board:front`. An unqualified ID must be unique. A single choice can open automatically. An ambiguous or unsupported scope requires an explicit choice. |
| sheet | Sheet ID. Without it the viewer opens a sheet of the initial selection if that fits the initial board, otherwise the first sheet that shows the initial board, otherwise the first sheet. Choosing another board later keeps the current sheet if it shows that board and otherwise opens the first one that does. |
| view, allowedViews | `pcb`, `schematic`, `3d`, `checks`, `copper`, `parts`, `guides`. The first supported allowed view is the default. Explicit unsupported requests show an explanation. Guide coordinates are normalized separately by axis. |
| selected | Stable part or board-local net ID, for example `stage:upper` or `net:front:stage:middle`. References and aliases never identify objects. |
| interaction | Optional booleans pan, zoom, select and path default to true. Selection disabled also blocks path picking. |
| theme, height | dark (default), light or auto. CSS length or numeric pixels, default 36rem. Prefer 540px or more for side-by-side tools. Compact panels scroll within the viewer. |
| load | eager (default), visible on intersection, or manual via Load viewer or `await viewer.load()`. Loading again reads the original source. |
| fullscreen | `{href, revision}` with a trusted HTTP(S) destination and its full view revision. Link is hidden on mismatch and while stale. The host supplies this association. |
| subscribe | Optional function for src mode, described below. |

Keyboard commands apply within the focused mount. Use 1–7 in the order
above, C for Copper, / to search, + and − to zoom, 0 to fit and arrows to
pan the drawing. Drag in 3D to orbit and Shift-drag to pan. Use the menu
or Shift+F10 on an object, arrows, Enter and Escape. Back follows local
navigation history without changing the host URL. Each occurrence has its
own camera and layer choices. Refs in the PCB view switches the reference
labels. A label without room between the copper stays out until you zoom in.
The button then counts the visible labels, for example `Refs 12/30`. Parts lists the selected board first, then the
other boards and unassigned parts, each by reference. Selection follows the validated reverse map
and board graph. Explicit connector actions navigate to a peer terminal.
They never extend a physical path.

Updates supersede in-flight loads. A current invalid read retains the last
accepted snapshot with a short warning that omits source and exception text.
A different project resets navigation. Reusing a trace ID on a different net
expires the old selection, path start and affected history entries. An instance
that changes design loses its saved cameras and layers even when inactive.
Unchanged scopes keep their settings. Disposing twice is safe. The inspector
shows board-local coordinates and illustrative envelopes or missing-model
proxies. Circuit-only inputs support schematic and parts. Neither version contains
stored fills. A snapshot cannot establish freshness or external test results.

## CLI and development boot

Import `packViewer(destination?)` and
`stageProject(packageDir, newDirectory, view, options?)` from
`tools/pack-viewer.mjs` in a Node build. The latter validates the view,
owns data and src, and stages exactly index.html, offline.html, view.json,
mount.js, viewer.css and LICENSE.zfb.txt. Only pass JSON options. For an
installed prebuilt package, copy the same three static assets and fill the
single boot element in each supplied page. Keep the tag outside user content.

```html
<script type="application/json" id="zpg-boot">{"src":"./view.json"}</script>
```

Replace its text using `JSON.stringify(options).replaceAll("<","\\u003c")`.
Use a replacement callback to preserve literal dollar signs. For offline.html
supply `{data: view}` plus any presentation options and omit src. The resulting
offline document needs no other files. Do not ship the unfilled offline
template. Both pages call `boot(root, referenceElement, subscribe?)` once.
It returns the same handle as mount and defaults to 100dvh. The manual site
bootstrap also recognizes this reference. Use only project assets for CLI output.

For a development host replace the single boot call with a subscriber.
No listener or service is started by the default pages.

```js
import { boot } from "./mount.js";
const handle = boot(document.getElementById("viewer"),
  document.getElementById("zpg-boot"), notify => {
    const changed = event => notify(event.detail);
    window.addEventListener("zpg-revision", changed);
    return () => window.removeEventListener("zpg-revision", changed);
  });
```

The event detail is a revision only, with project, epoch, sequence and
manifest. After initial loading has started each notification refetches
the original URL and accepts only an exact revision match. The host owns
the transport. No event can supply a replacement URL, executable code,
project contents or a write operation.
