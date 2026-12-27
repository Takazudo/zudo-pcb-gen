# zudo-pcb-gen

An experimental application for structured circuit authoring and PCB inspection.
[Project tracker](https://github.com/Takazudo/zudo-pcb-gen/issues/1) ·
[Architecture and ownership](docs/architecture.md) · [Feature matrix](docs/parity.md) ·
[Fixture policy](docs/fixtures.md) · [Dependency evaluation](docs/dependencies.md)

## Verify the foundation

Start from a clean Git checkout. Use Node 24.22.3, npm 11 and a local Chrome
or Chromium. No application credentials, private packages, project data or
KiCad installation are required.

```sh
npm ci --ignore-scripts
CHROME_BIN="$(command -v chromium)" npm run verify
```

Set `CHROME_BIN` to the installed browser executable on other systems.
Without it Playwright looks for its matching browser in the usual cache.
Verification runs strict TypeScript, source and fixture checks, Node tests,
a ZFB build, asset verification and a headless Chromium integration test.
The test intercepts requests for the built root route and serves only the
staged bytes. It checks a hidden component, its computed CSS and an update.

- `npm run check` checks types and both staged and working files.
- `npm test` runs fast contract and policy tests.
- `npm run build` builds the nonvisual host under `tests/host/dist`.
- `npm run package` stages a fresh verified local directory under `artifacts`.

The host is a build test. The interactive viewer, authoring examples and desktop
wrapper are future milestones. Nothing here establishes KiCad compatibility
or manufacturing readiness. CI has read-only repository permissions and no
release, publication or deployment step.
