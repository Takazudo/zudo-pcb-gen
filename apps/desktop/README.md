# Read-only desktop experiment · [#5](https://github.com/Takazudo/zudo-pcb-gen/issues/5)

**Recommendation** — keep Tauri v2 as an experimental Unix host. Verify
the packaged app on each target before adopting it. Keep the browser
viewer independently usable. Use the [ZFB desktop guide](https://zfb.zudolab.dev/docs/build-with-zfb/deployment/desktop-deployment/)
static bundle with a Rust command layer (modes A/C). No sidecar, local
server or Node process is needed in the installed app.

## Build and exercise

With Node 24.22.3, npm 11, stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
for your OS, start at the repository root. On Linux the GTK3 and
WebKitGTK 4.1 development packages and matching runtime helpers are needed.
Use the committed Cargo.lock. In particular the Tauri 2.11.6 menu API
needs a compatible macro version, pinned here to 2.6.3.

```sh
npm ci --ignore-scripts
cd apps/desktop
node build.mjs
node --test bridge.test.ts
cargo test --locked --no-default-features
cargo test --locked
cargo build --locked
# With system Chromium and the matching Playwright WebKit installed
CHROME_BIN="$(command -v chromium)" DESKTOP_SHOTS=1 node --test browser.test.mjs
# With a working native display and system WebKit
cargo run --locked
```

The two browser engines run in sequence. WEBKIT_BIN optionally selects the
Playwright WebKit executable. DESKTOP_SHOTS writes local synthetic captures
under test-results. The core-only Rust suite needs neither GTK nor Tauri.
The full suite adds a real Tauri Channel test. Building embeds the staged
assets into a native executable. There is no release or installer step.

Make two disposable synthetic directories from apps/desktop in a separate
terminal. Keep this Node REPL open as the external editor.

```js
const fs = await import("node:fs")
const {example} = await import("../viewer/src/demo.ts")
const root = fs.mkdtempSync((await import("node:os")).tmpdir() + "/pcb-test-")
for (const name of ["one","two"]) {
  fs.mkdirSync(root + "/" + name)
  fs.writeFileSync(root + "/" + name + "/drawing.json", example.replace("Beacon",name))
}
const file = root + "/one/drawing.json"
function replace(text) {
  fs.writeFileSync(file + ".tmp",text)
  fs.renameSync(file + ".tmp",file)
}
console.log(root)
```

1. Use **Open folder** or Ctrl/⌘ O and choose one. Select PULSE, hide
   B.Cu, zoom in once and pan with the arrow keys on the focused stage.
2. Run `fs.writeFileSync(file,"{")`. Expect Stale with the old board.
   Run `replace(example.replace("PULSE","Clock"))`. Expect Current
   and Clock selected at 125% with the previous pan and B.Cu still off.
3. Run `replace(example)` then `replace(example.replace("PULSE","Beat"))`
   as two separate saves. Verify each update. Run
   `for(let i=0;i<20;i++) replace(example.replace("PULSE","R"+i))`.
   Expect the last name R19 and the same inspection context.
4. Run `replace(example.replace('"pulse"','"new"'))`. Expect Selection
   removed and isolation cleared. Choose two while repeating saves in one.
   Expect a fresh camera, both layers on, no selection and no subsequent
   replacement from one. Cancel a new picker and check focus returns.
5. Check the input hashes against the external writer's bytes. Repeat in
   the packaged app, including failed picker and stale recovery, on every
   intended platform. Record tested SHA, platform, screenshots and observed
   states separately from the mocked route results.

## Boundary and limitations

- [build.mjs](build.mjs) stages the shared viewer page, ZFB config,
  zudo-react client and CSS in a fresh build directory. It rebases imports
  and binds the picker to the existing open function. This is a temporary
  build seam tied to the viewer entry names until an exported host hook
  is coordinated. Only index.html, hashed JS and CSS enter dist. The
  browser shell and its approved bytes are unchanged. Build outputs and
  caches stay outside the chosen project. No runtime installation writes.
- [install.ts](install.ts) uses the native adapter only in a Tauri window.
  One action serves the toolbar, keyboard activation and Ctrl/⌘ O. Native
  selection owns Escape while open. Cancel preserves the previous project.
  A failed watch has a dismissible dialog. The footer marks watch mode.
  The command is hidden in the independent 3D inspector.
- [src/main.rs](src/main.rs) exposes pick, read, generation and close.
  The native picker creates one active grant with a monotonically issued
  handle. No path arguments, filesystem plugin, writable resources,
  remote content, arbitrary command execution or model/library access.
  The entire manifest is one UTF-8 drawing.json, max 1 MiB, in the chosen
  local directory. See the [viewer format](../viewer/README.md).
  This tests the shared board and schematic **projection** only. No live
  KiCad project, Copper or 3D reload, CLI integration, or linked file set.
- [src/lib.rs](src/lib.rs) pins the real directory, checks its identity,
  opens the fixed leaf relative to that descriptor with NOFOLLOW and
  NONBLOCK, rejects nonregular and multiply linked files, bounds reads
  and checks for replacement. It watches the nonrecursive parent and
  checks both rename paths. Access events and unrelated files are ignored.
  A watch error or moved root requires reopening. Network filesystems,
  Windows reparse points, and silent OS event loss require additional work.
  Manual Refresh remains available.
- [bridge.ts](bridge.ts) invalidates immediately and waits 120 ms after
  the last change before reading. Each update goes through the shared
  [parser and Session](../../packages/ui/project.ts), including SHA-256
  of exact bytes and a generation check after parsing. Session rejects
  late responses across project epochs and sequences and keeps the
  previous drawing only within a project. No project writes means every
  observed change is external. A future writer must compare the full
  source revision, preserve unrelated data, stage recoverable replacements
  and identify self-events by expected resource, revision and byte hash.
  Suppressing events for a time window would hide concurrent edits.

## Evidence map and follow-up

- Rust tests use fresh temporary directories, real events, both sides of
  renames, two successive replacements, invalid UTF-8, partial writes,
  deletion, recovery, sibling noise, links, root swaps and channel delivery.
  Node tests cover exact BOM and CRLF hashing, coalescing, stale state,
  recovery, removed IDs, pending reads, old events and changed generations.
- [Browser tests](browser.test.mjs) serve only the built root at localhost,
  replacing the Tauri transport. Chromium and WebKit exercise the same
  synthetic breakout at 390, 819, 820, 821, 822 and 1440 × 900, DPR 1,
  en-US, dark, reduced motion. Compare board, zoom, stale, menu and empty
  shots with the [browser route](../viewer/README.md). The extra button
  consumes title width, leaving the drawing geometry and Wind gap (6 px),
  control height (32 px), panel spacing and 820 px transition unchanged.
  Long titles truncate. The workbench currently supports English and a
  fixed dark palette. A distinct visual review and packaged Linux and
  macOS verification are still required. The root verification suite
  does not run these desktop commands.
- Design review used zudo-text 9e41823 (backend bridge, context menu,
  dialog focus), zudo-pattern-gen 565d764 (composer controls, dialog shell,
  context menu tests), zudo-doc-cloud 1fcfe2e (modal layer and link wizard),
  zudo-css-wisdom 164bb6a (spacing, sizing, states, overlays) and
  zudo-test-wisdom 5620682 (test levels, tiers, integrity, visual and
  Tauri recipes). The interaction baseline favors keeping the selected
  net and drawing central during a refresh. No reference project data or
  private packages are bundled.
- zudo-tauri-wisdom ff1a3c0 informs the typed adapter and debouncing.
  zudo-front-builder 4595c13 describes incremental content rebuilding.
  [CCResDoc](https://github.com/Takazudo/ccresdoc/blob/de353f7b778654a0681ab57bfeb602ce33af1b30/docs/architecture/node-free-runtime.md)
  uses a native ZFB runtime for generated documentation. Reconsider that
  cost when live documentation needs page invalidation. Authorization,
  watching, parsing and revision reconciliation belong with the project
  host and shared model.
