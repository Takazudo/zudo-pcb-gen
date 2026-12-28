# PCB Gen field guide

[Build the two examples](start.md) · [Inspect the tap](inspect.md) ·
[Try a source edit](author.md) · [Recover from errors](troubleshoot.md)

[Format selection](formats.md) · [Architecture](pipeline.md) ·
[Documentation decisions](scope.md) · [Evidence and limits](verification.md)

## Build a local circuit-doc project

Run from the repository root on Linux with Node 24.22.3, npm 11, Python
3.10+, Git and public npm registry access. No KiCad or browser is required
for this build. Use a writable temporary location outside the repository.
The example script alone needs only Node.

```sh
node docs/workflow/examples.mjs
tools="$(mktemp -d)"
npm install --prefix "$tools" --ignore-scripts --no-audit create-zudo-circuit-doc@0.2.4 pnpm@11.5.2
PATH="$tools/node_modules/.bin:$PATH" node docs/workflow/build.mjs
```

The [public initializer](https://github.com/Takazudo/zudo-circuit-doc)
scaffolds a new local host. The script initializes an empty Git repository
there for the history plugin, installs the generated workspace with strict
peer checking, validates the empty evidence contract and replaces eight
narrative pages. It injects verified observations into Verification, builds
the site and checks the rendered headings, table, generated catalog, scan
and internal links. Any failed assertion or command stops the build.

Use the printed **Local output** directory with
`python3 -m http.server 3001 --bind 127.0.0.1 --directory PATH`.
Visit `http://localhost:3001/docs/project/` and `/docs/verification/`.
For source changes edit these Markdown files and rebuild in a new host.
The [dependency record](dependencies.md) preserves the host lockfile.
The build checks its SHA-256, writes it into the fresh host and runs
`pnpm install --frozen-lockfile --strict-peer-dependencies`. A mismatch
stops the build. Keep the record in Git. The temporary host, examples and
tools are disposable. The lock fixes dependency resolution, while platform
binaries and generated site metadata can still differ.

The catalog intentionally has zero records. Expect skipped CAD, placement
and empty-record checks. The scaffold can warn that some agent reference
links remain plain text. Its history starts empty. A successful scan with
zero canaries gives no assurance about unrelated content. Only these
fixed synthetic examples and guide pages belong here. No project file,
screenshot or generated output is needed in Git.

## Related contracts

See the [circuit schema](../../packages/circuit/README.md),
[compiler](../../packages/compiler/README.md),
[layout and receipt rules](../../packages/board-generator/README.md),
[KiCad versions](../../packages/kicad/README.md),
[viewer drawing](../../apps/viewer/README.md),
[copper graph](../../packages/connectivity/README.md),
[3D limits](../../packages/scene/README.md) and [native protocol](../parity.md).
The repository's own verification command is separate from the guide build.
