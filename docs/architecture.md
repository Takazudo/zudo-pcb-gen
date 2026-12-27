# Foundation decisions

## Libraries and adapters

Use one private root npm project, an exact lockfile, ESM and strict erasable
TypeScript. Run pure tests directly with Node 24. Import source by explicit
relative `.ts` path, for example `../contracts/index.ts` from a sibling package.
There is no package publishing or path alias resolution step. Keep the public
entry of each package browser-compatible. Separate host-only entry points may
import Node or native APIs. Never re-export them from a browser entry point.

| Owner after foundation integration | Exclusive paths | Contract |
| --- | --- | --- |
| A [#2](https://github.com/Takazudo/zudo-pcb-gen/issues/2) | Root files, CI, tools, tests/host, tests at root, docs here and packages/contracts | Shared values and build/test policy. Serialize changes here through the integration owner. |
| B [#8](https://github.com/Takazudo/zudo-pcb-gen/issues/8) | packages/kicad | Pure format parser and preservation model, separate host adapter for version/CLI reports. Emit typed snapshots and diagnostics. |
| C [#10](https://github.com/Takazudo/zudo-pcb-gen/issues/10) | apps/viewer, packages/ui | Own the ZFB pages, commands, state, browser reader, application assets and built browser tests. Consume a synthetic reader until integration. |
| D [#4](https://github.com/Takazudo/zudo-pcb-gen/issues/4) | packages/circuit, packages/compiler | Own versioned author JSON, validation, normalized logical data and pure compilation. No host reads or board placement. |

B, C and D can start independently from the verified integrated A revision.
None imports another's in-flight implementation. Put Node tests in
`packages/<owner>/**/*.test.ts`. C should run the real viewer build and browser
suite from a Node integration test in packages/ui, invoking the root-installed
ZFB binary with apps/viewer as cwd. Keep fixtures per owner. A root dependency,
policy, CI or contract change needs a separate coordinated integration step.
Refresh the base and exact checks on every integration. Future pure geometry
consumes normalized board data. Rendering reads geometry, generation consumes
logical and board models, and independent checks read native reports or
reparse exported bytes. Keep documentation generation outside these loops.

## Shared data v1

[Contracts](../packages/contracts/index.ts) are in-memory interfaces and
checked constructors. Each adapter validates untrusted input before creating
a snapshot. The envelope version and each source format version are separate.
Reject unknown required versions with source diagnostics. Preserve unrelated
native expressions, order and opaque IDs when reading, and refuse edits that
cannot preserve them. Do not silently promote lossy imports to editable designs.

- Signed safe integer nanometres throughout. One mm is 1,000,000 nm and one
  mil is 25,400 nm. Parse exact decimal mm strings at the boundary. Reject
  sub-nm or overflow unless a format adapter explicitly defines a diagnosed
  conversion. Use wider exact intermediates for geometry products and sums.
- Board coordinates use the source document origin, top view, x right and y
  down. Sheet coordinates use that sheet's origin. Keep footprint-local
  coordinates distinct. Angles are clockwise microdegrees modulo 360,000,000.
  Adapters own unit, origin, orientation and back-side transforms. Translate
  to local origin, mirror local x when specified by the source transform,
  rotate, then translate to the anchor. Never implicitly mirror stored back
  copper for viewing. Bottom-view mirroring and zoom are display operations.
  Record the separate plot datum and axis transform for CAM and model units,
  handedness and board surface datum for 3D. Round-trip asymmetric examples.
- Identity is project-scoped. Persist immutable author IDs. Map native UUIDs
  with instance path and entity kind into opaque object IDs. Preserve original
  references and the mapping in the adapter. Names, display references, array
  positions and geometry are unstable. Reject collisions. If a stable mapping
  is impossible, report the ambiguity and expire selection. Never guess.
- An origin identifies a logical resource, SHA-256 of exact bytes, format and
  version. Object spans are half-open UTF-8 byte ranges. Host-only paths stay
  behind the adapter. Hash every relevant input including configuration and
  authorized libraries. The v1 manifest is SHA-256 over UTF-8 compact JSON
  `[1, [[id, hash, format, formatVersion], ...]]` sorted by unique ASCII ID.
  Use Web Crypto in a secure context or localhost. A digest identifies bytes,
  without granting access or authenticating the source.
- Diagnostics carry stable namespaced codes, severity, actionable text and
  where possible origin, object and remedy. Preserve ignored checks separately.
  A partial result needs explicit warnings and feature restrictions. Failure
  carries at least one diagnostic and no replacement snapshot.
- Allocate a new epoch on each open and increment sequence before invalidating
  work. Compare all request fields on success **and** failure, even after an
  abort. Publish only a complete current snapshot. Keep the last valid state
  marked stale during bad writes within one project. Never reuse it across
  projects. A future save must compare the full revision against freshly read
  inputs and support recovery. Generated output records input revision, tool
  version, options and byte hashes. Write new files in dedicated writable
  staging, outside source and installed resources. No author-file overwrites.

## Frontend and desktop boundary

[ZFB 10.2.0](https://github.com/Takazudo/zudo-front-builder/tree/1af90f7064a94ad165b8530bd2068eae3d0b154c/docs/src/content/docs)
supplies the automatic JSX transform, zudo-react, Wind and native bundler.
The test page uses the server-side clientScript helper and a hashed client
entry. A single mountClient component root owns live signals. Passing a raw
DOM element to mountClient failed preflight in the browser even though it
type-checked. Keep request state out of server module scope. Use cleanup on
unmount for subscriptions and canvases. Strict Wind spec 1 sees complete class
names with named role tokens. Add authored CSS for application-specific layout.
The hidden probe is independent of the viewer and is never a production route.

Prefer the [static desktop mode](https://zfb.zudolab.dev/docs/build-with-zfb/deployment/desktop-deployment/)
first. Browser and desktop consume the same immutable built viewer. Inject a
SnapshotReader with an opaque project capability. Native operations own the
picker, canonical containment, symlink checks, allowlisted libraries and models,
watchers, cancellable subprocesses, output and cache locations. The frontend
gets no arbitrary read, write, process or shell command. The browser adapter
accepts validated snapshots and advertises unavailable native capabilities.

ZFB can rebuild changed content and serve generated documentation. It does
not own project authorization, native file parsing, revision races or view
reconciliation. [CCResDoc](https://github.com/Takazudo/ccresdoc/blob/8ea6308/docs/architecture/node-free-runtime.md)
demonstrates a separate native ZFB runtime with Node plugins removed. Defer it
until incremental document refresh justifies lifecycle and packaging costs.
The [Tauri guidance](https://github.com/Takazudo/zudo-tauri-wisdom/tree/ff1a3c0/src/content/docs)
supports swapping the bridge and debouncing watcher events. T must watch the
authorized parent directory, filter to approved resources, handle both sides
of renames, and test **two consecutive atomic replacements**, an invalid
intermediate and recovery, and a project switch during a pending parse.
Identify future self-writes by expected revision and bytes. Preserve pan,
zoom, layer state and surviving selection and explain removed selections.
Require browser mocks, Chromium and WebKit, then real packaged filesystem and
native boundary proof on each target. Tauri adoption remains undecided.

## Interaction evidence for the viewer owner

Source and test review informed these choices. No private workspace dependency
or source is copied. The public test host has no visible UI.

- zudo-text at 9c715eb, context-menu, use-context-menu and use-dialog-layer
  with their tests and Tauri bridge guidance. Capture the invocation target,
  support keyboard anchors and restore focus even when a pointer never focused
  the target. Route Escape to the top layer only.
- zudo-pattern-gen at 1977c60, composer and move toolbars, context menu guide,
  dialog shell CSS and tests. Group compact controls and show pressed state.
  Keep placement, roving focus and dialog trapping separate from commands.
- zudo-doc-cloud at 1fcfe2e, link wizard, modal layer and anchored menu CSS
  and tests. Capture intent once for all entry points. Make background content
  inert in a modal and distinguish Tab, Escape, outside and selection dismissal.
- [CSS guidance](https://github.com/Takazudo/zudo-css-wisdom/tree/164bb6a/src/content/docs)
  on app spacing, size tiers, stacking contexts and states. Use semantic
  control sizes, paired gaps and insets, viewport overlays outside transformed
  canvas layers, pointer-specific hover and distinct focus-visible and selected
  feedback. Compare computed styles and geometry at real zoom levels.
- [Test guidance](https://github.com/Takazudo/zudo-test-wisdom/tree/b43d20f/src/content/docs)
  on levels, tiers, integrity, visual regression and Tauri. Keep pure contracts
  fast. Test built routes in real browsers with independent expected outcomes.
  Match fixture, viewport, fonts, locale, theme, scale and motion in inspected
  screenshot pairs. Exercise 390, 820, 821 and 1440 px plus actual breakpoints,
  loaded, empty, loading, stale, invalid, compact and overlay states. Include
  keyboard, edge placement, long labels and unavailable 3D. Record exact SHA,
  environment and outcomes. Require distinct visual review on visible changes.
