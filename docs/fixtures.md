# Source and output boundaries

Public Git, logs, issue evidence, documentation, browser assets and eventual
desktop bundles accept original synthetic examples or materials with explicit
distribution approval. Start with synthetic examples only. Never import a
private snapshot, its derivatives, private screenshots, local paths or private
identifiers. Redaction or renaming alone cannot establish permission.

1. Design a new minimal example from the behavior under test. Explain the
   independent expectation and include a deliberate failure. Keep original
   inputs, experiments, caches and comparison logs outside the checkout. Run
   third-party comparisons in a separate dependency tree. Never send project
   data to a remote viewer or service.
2. Put small text fixtures directly under `packages/<owner>/fixtures` or
   `apps/viewer/fixtures`. Use simple ASCII stems and an allowed JSON, XML or
   KiCad text extension. In the same directory add `inventory.json`, an object
   keyed by exact filename. Each entry has `kind` equal to `synthetic`, a
   nonempty `recipe` describing how it was created, and lowercase `sha256`
   of the exact stored bytes. Keep LF line endings. See the
   [policy tests](../tests/policy.test.mjs). Review authorization and extend
   policy separately before admitting any other format or source category.
3. Run `npm run check` before committing and inspect the staged diff and
   history before pushing. The gate checks both index and working files,
   rejects symlinks, opaque payloads and unlisted data, and pins fixture bytes.
   It cannot infer authorship or catch arbitrary data embedded in source.
   Manually inspect inline fixtures, dependencies, source maps and all output.
   Where restricted references exist, independently compare private file and
   content markers in restricted scratch. Do not put those markers in CI.
4. Build from clean public inputs. The test host stages only three pinned
   generated assets and a pinned MIT notice. Internal route metadata stays
   out. A changed asset requires a fresh build and inspection of both source
   and resulting bytes before updating approval hashes. A digest mismatch is
   a failure. Never auto-approve build output. The viewer and desktop each
   need a reviewed inventory and scan of the actual final contents, including
   nested archives. No public-copy directory, arbitrary fixture glob, external
   upload, generated report or release artifact is part of this foundation.

A CI check runs after push. It cannot revoke a disclosure. Stop before pushing
when origin or authorization is uncertain. Tests on private material and any
captures remain restricted, including on failure.
