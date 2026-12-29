# PcbStage in a static document

Use a same-origin iframe for each inspector. The frame gives the browser
viewer its own document focus, shortcuts, stylesheet and viewport. Circuit
Doc owns navigation, theme and the outer height. The viewer owns the
drawing, menus, selected object and camera. No host listener, shared
mutable cache or ModelStage registration is needed. This isolates UI
state only. Use trusted local assets and trusted build configuration.

## Generate static pages

Use Node 24.22.3 and npm 11 in ZPG. After `npm ci --ignore-scripts`, run
this example as a module from the repository root with a new output path.
It creates a divider Fullset page and a sibling frame in the same directory.

```js
import { writeFileSync } from "node:fs";
import { packViewer, stageProject } from "./tools/pack-viewer.mjs";
import { stagePage } from "./packages/pcb-stage/index.mjs";
import { divider } from "./packages/project/examples.ts";
import { readProject, compileProject, toView } from "./packages/project/index.ts";

const { manifestBytes, resources } = divider();
const data = toView(await compileProject(await readProject(manifestBytes, resources)));
const pack = packViewer();
stageProject(pack, "boards", data);
writeFileSync("boards/diagram.html", stagePage({
  src: "./view.json", board: "board:front", selected: "net:front:stage:middle",
  allowedViews: ["schematic"], view: "schematic", load: "visible",
  interaction: { pan: false, zoom: false, path: false },
  fullscreen: { href: "./", revision: data.revision }
}));
```

Copy the resulting browser files together under the host's static asset
root, including LICENSE.zfb.txt. Keep the full page and its snapshot at a
stable, revision-specific location. The local example uses one immutable
directory. The frame resolves URLs from its own page. Full screen opens
the associated Fullset page in a new tab. V checks the supplied revision
and hides the link on stale or mismatched data. The host is responsible
for the destination bytes.

For the second page, use `view: "pcb"`, `allowedViews: ["pcb","copper","3d"]`
and `load: "manual"` with the same source and revision. The frame loads
its module and stylesheet up front. V waits for Load viewer before fetching
the snapshot and creates a canvas only on entering 3D. For precompiled
input replace `src` with `data`. This includes the snapshot bytes in the
HTML even when rendering is deferred. V validates both forms. Use
`instance:panel` and `front:upper` for board and part on the twoBoard
fixture. Turning off selection also disables initial selection. See
[viewer options](viewer-api.md) for the full contract. Theme defaults
to auto (browser preference), independent of host theme overrides.
Set light or dark explicitly to pin a palette.

## Register with MDX

In a Circuit Doc consumer, add this component to the existing
`mdxExtras` map in `src/chrome-bindings.tsx` alongside
`...circuitDocMdxExtras`. Adjust the asset prefix for the static host.

```tsx
function PcbStage({ name }: { name: string }) {
  if (!["diagram", "board"].includes(name)) throw Error("Unknown stage");
  return <iframe title={"Divider " + name} src={"/boards/" + name + ".html"}
    style={{ display:"block", border:"0", width:"100%", height:"clamp(36rem,75vh,48rem)" }} />;
}
```

```mdx
<PcbStage name="diagram" />

<PcbStage name="board" />
```

Removing the frame releases its document. For explicit updates use the
same-origin frame's `contentDocument.getElementById("viewer").viewer`
after load. It exposes V's load, update and dispose methods. Recreate
the frame to mount afresh. No options are read from query strings.

## Plain HTML

For the same isolation use `<iframe title="Divider schematic"
src="./boards/diagram.html" style="width:100%;height:75vh;border:0"></iframe>`.
In an already isolated page the direct mounting equivalent is

```html
<link rel="stylesheet" href="./boards/viewer.css">
<div id="board"></div>
<script type="module">
  import { mount } from "./boards/mount.js";
  const viewer = mount(document.querySelector("#board"), {
    src: "./boards/view.json", selected: "stage:upper", view: "pcb",
    allowedViews: ["pcb", "copper"], theme: "auto", load: "manual"
  });
  await viewer.load();
  // Call viewer.update(nextSnapshot) on replacement and viewer.dispose() on removal.
</script>
```

## Opt-in host verification

Use a read-only local Circuit Doc clone containing commit
`1a1fa15921cb7e6af1da392a58ef82775b356af1`, a **new** scratch directory
outside both checkouts and a directory containing Node 26.15.0 and
pnpm 11.5.2 executables. Keep Node 24.22.3 first on the calling PATH.
Install Chromium and Playwright WebKit with system libraries first.

```sh
npm ci --ignore-scripts
node_modules/.bin/playwright-core install webkit
CHROME_BIN=/usr/bin/chromium node tools/verify-circuit-doc.mjs \
  /path/to/zudo-circuit-doc /tmp/new-consumer /path/to/node26-and-pnpm/bin
```

The command archives only the pinned build inputs. It runs a frozen pnpm
install, package build, minimal circuit checks before and after registration,
and the minimal example build. History is disabled in the archive because
there is no Git database. The reference checkout stays untouched. Only
static browser resources pass into the consumer. The host uses its required
root base with frames under `/boards/` and the full app under `/boards/full/`.

The local browser pass covers `/docs/project/control/`, `embedded/` and
`occurrences/` under the same project prefix. It prints asset digests and
browser measurements and retains the scratch build and `shots/{chromium,webkit}`
for local comparison. Use fresh scratch paths for repeat runs.
