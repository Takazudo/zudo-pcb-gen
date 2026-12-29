# Dependency decisions

The foundation uses only public, pinned development tooling. ZFB and its
matching runtime 10.2.1 are MIT, including the zudo-react entry points and
Wind compiler. npm resolves the platform binary and slugify helper. The
runtime package brings Hono. TypeScript 6.0.3 and Playwright Core 1.66.1 are
Apache-2.0, Node types and undici-types are MIT. Playwright Core needs a
separate browser. The integration package includes the ZFB notice. Inspect
the lockfile and bundled notices again for each distribution. No license
choice for this repository or clearance for third-party distribution is
implied.

## EDA options

Findings use upstream source, manifests, license files and documentation.
Links identify inspected revisions. Dates are tip commit dates, a maintenance
signal with no guarantee of support. Only the two marked toolkit experiments
exercised data interchange here. No EDA package enters the dependency graph.

| Candidate and activity | Compatibility and cost | License signal and decision |
| --- | --- | --- |
| [KiCad](https://docs.kicad.org/10.0/en/cli/cli.html), maintained 10.0 manual | Native versioned files, reports and exports provide the independent reference. Requires a compatible installed binary and controlled library environment. See [native gate](parity.md). | [Mostly GPL-3.0-or-later](https://www.kicad.org/about/licenses/) with separate third-party and library terms. Use an external reference installation. |
| [ZiroEDA](https://github.com/ZiroEDA/ziro-designer/tree/b973edb75927d5352fde3c4b574c5815a11ec34d), Dec 25 2026 | KiCad 10 browser port. Its editor, compatibility layers and services span a pnpm workspace with 32 package manifests. Upstream round-trip claims need independent drift tests. | GPL-3.0-or-later. Interaction and format research only. Avoid inheriting a second application stack. |
| [ECAD Forge](https://github.com/SunboX/ecadforge_app/tree/73b69cb437dc5ab9a966adbb5b4445c9dd74d1f0), Dec 26 2026 | Browser viewer 1.16.2 combines 12 direct dependencies including KiCad, Gerber and CircuitJSON toolkits, polygon processing and Three.js. Shares parser ancestry with the experiments. | AGPL-3.0-or-later. Design reference only. Cannot serve as independent verification of those parsers. |
| [kicad-toolkit](https://github.com/SunboX/kicad-toolkit/tree/e933f2c918e600fa8bb630f8491ef505d1feb265), Dec 26 2026 | Isolated 1.3.66 experiment matched synthetic schematic terminals, pads, tracks and vias. Nested pads used mm while native track and via values required mil conversion. SVG presence leaves fidelity untested. About 3.51 MB unpacked plus shared dependencies. | GPL-3.0-or-later. Keep isolated pending license and coverage decisions. |
| [gerber-toolkit](https://github.com/SunboX/gerber-toolkit/tree/57fe9c0e7fbe075c18e2fa756a453035bb34df45), Dec 25 2026 | Isolated 0.4.18 experiment recovered synthetic plot outline, layer count, X2 labels and metric plated drill hits with an axis conversion. No clearance, mask or connectivity proof. About 0.90 MB unpacked plus dependencies. | GPL-3.0-or-later. Keep isolated. Both toolkits pulled circuitjson-toolkit 1.4.32, AGPL-3.0-or-later, about 4.87 MB unpacked, and fflate. |
| [tscircuit](https://github.com/tscircuit/tscircuit/tree/2d70b864a6ba4b9267ea922fb561ef5eb4200789), Dec 26 2026 | TypeScript authoring and Circuit JSON are relevant interchange candidates. The 0.0.3391 umbrella manifest has 77 direct dependencies. An adapter needs identity, unit and constraint loss tests. | MIT root. Defer umbrella package and review narrower packages separately. |
| [atopile](https://github.com/atopile/atopile/tree/619eda7f777558a3e500dbad9cc2941712881495), Mar 11 2026 | Constraint-oriented compiler reference. Requires Python 3.14, native build tooling, Zig and a forked build dependency. Its language would require a separate authoring pipeline. | MIT root. Study diagnostics and reuse patterns only. Recheck active branch before evaluation. |
| [KiCanvas](https://github.com/theacodes/kicanvas/tree/b031159eb74aaa7eef2b026fd85d35bc05ff2095), Apr 29 2026 | Embeddable renderer, zero declared root runtime dependencies. README excludes KiCad 5 and notes gaps even for 7. Verify 10 fonts, geometry and selection before reuse. | MIT with notices. Keep as a potential differential viewer. |
| [Freerouting](https://github.com/freerouting/freerouting/tree/79d9e32953c5837dc83e9ceb981880c1f4eaaa02), Dec 26 2026 | DSN/SES path requires conversion, local Java tooling (build targets 25), deterministic settings and native post-route checks. Maintainer explicitly limits support time. | GPL v3 license file. Defer to isolated routing evaluation. No hosted service or binary bundled. |
| [Tracespace](https://github.com/tracespace/tracespace/tree/64bd2ab74e6dde92aec54052893317d1b80b3ecc), Jan 20 2025 | Gerber and drill to SVG pipeline. v5 is labeled in development. Multiple packages and API churn add maintenance risk. Rendering cannot prove electrical continuity. | MIT root. Revisit a pinned parser for differential CAM checks. |
| [KiCad JLCPCB Tools](https://github.com/Bouni/kicad-jlcpcb-tools/tree/cb1e9c243c319cf923f95b980051ef810b250f65), Dec 25 2026 | BOM, placement, variant and part mapping reference. Needs KiCad plugin runtime and a parts database. Vendor data freshness and rotation conventions require separate evidence. | MIT plugin. Data rights separate. Compare offline synthetic semantics only. |
| [InteractiveHtmlBom](https://github.com/openscopeproject/InteractiveHtmlBom/tree/e014cadb1be0d5b6e8484423d0fd6defacf10cce), Dec 19 2026 | Useful assembly cross-selection reference. Python 3.8+, wxPython and jsonschema add a separate desktop toolchain. Generated HTML can embed project data. | MIT plugin plus third-party notices. UX reference only. |
| [kicad-utilities-wasm](https://github.com/FixturFab/kicad-utilities-wasm/tree/f50d2ee94b89cbfebfb52f4414bd2c92ac3d150a), Jun 12 2026 | Partial validation and STEP/DSN paths. Upstream lists approximately 7 MB WASM, Emscripten and cross-origin isolation for threads. Native report equivalence and desktop headers unverified. | README points to KiCad GPL v3. Root package lacks a clear license field. Defer pending full redistribution and build review. |

Package sizes are registry unpacked sizes, not transfer sizes or measured
browser costs. Before adoption, pin the precise transitive tree, inspect
source and artifact licenses and notices, measure download, startup and
memory on representative devices, test unsupported features and malicious
input handling, and compare semantics against independently produced native
outputs. Packaging, client delivery and hosted use each need their own review.
