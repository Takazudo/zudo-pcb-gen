export const style = `
dialog.copper {
  width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;margin:0;padding:0;border:0;
  border-radius:0;background:#0d1620;overflow:hidden;
}
.copper[open] { display:grid;grid-template-rows:auto minmax(0,1fr) auto }
.copper .bar { display:flex;gap:var(--gap);align-items:center;padding:.5rem var(--inset);
  background:var(--panel);overflow:auto;white-space:nowrap }
.copper .bar > * { flex:none }
.copper > .bar { flex-wrap:wrap }
.copper strong,.copper .ok { color:var(--accent) }
.copper .warn { color:#ffbc87 }
.copper .layout { display:grid;grid-template-columns:minmax(11rem,16%) minmax(0,1fr) minmax(15rem,21%);min-height:0 }
.copper section { min-width:0;overflow:auto;overflow-wrap:anywhere;padding:var(--inset);background:var(--panel) }
.copper section > * + * { margin-top:var(--gap) }
.copper section button,.copper input,.copper select { display:block;width:100%;min-width:0;max-width:100%;
  text-align:left;text-overflow:ellipsis;overflow:hidden;white-space:nowrap }
.copper select { background:#23303e;color:inherit;border:1px solid var(--line);font:inherit;
  border-radius:5px;min-height:var(--control);padding-inline:.375rem }
.copper .scene { display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0;min-width:0 }
.copper .scene .bar { background:#13202c }
.copper .stage { min-height:0;position:relative;overflow:hidden;
  background:radial-gradient(#263646 1px,transparent 1px) center / 20px 20px }
.copper svg { width:100%;height:100%;cursor:grab;touch-action:none;user-select:none }
.copper .legend { position:absolute;inset:auto var(--inset) var(--inset);display:flex;gap:var(--inset);
  padding:.375rem .625rem;border-radius:5px;background:#101924ed;overflow:auto;white-space:nowrap }
.copper [data-group][data-selected] { filter:brightness(1.3) drop-shadow(0 0 .12px #fff) }
.copper .stage p { position:absolute;left:5%;width:90%;top:42%;text-align:center }
.copper [data-part] { cursor:pointer }
.copper .split { border-top:1px solid var(--line);padding-top:var(--inset);margin-top:var(--inset) }
.copper .stack { display:grid;grid-template-columns:minmax(0,1fr);gap:var(--gap) }
.copper .popup { position:fixed;padding:var(--gap);background:var(--panel);border:1px solid var(--line);
  border-radius:6px;box-shadow:0 8px 24px #0008;max-width:calc(100vw - 8px);max-height:calc(100dvh - 8px);overflow:auto }
.copper .popup button { display:block;width:100%;text-align:left }
.copper ol { margin-bottom:0;padding-left:1.5rem;color:var(--muted) }
.copper label { display:block;color:var(--muted) }
.copper label select { color:#edf4fa }
.copper .status { padding:.375rem var(--inset);overflow-wrap:anywhere;background:#13202c }
.copper .status .report { overflow:auto;max-height:3.75rem }
.copper .status strong:not([hidden]) + .report { line-height:1.25rem;max-height:2.5rem }
.copper .status span { margin-right:var(--inset) }
@media (hover:hover) { .copper [data-part]:hover { filter:brightness(1.4);opacity:1 } }
.copper .editor .stack + .stack { border-top:1px solid var(--line);padding-top:var(--inset);margin-top:var(--inset) }
.copper .editor .route-pair { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--gap);align-items:center }
.copper .editor input { width:100%;margin-top:.25rem }
.copper .editor button { text-align:center }
.copper .editor .accept:enabled { background:var(--accent);color:#10202b;font-weight:600 }
.copper .editor summary { cursor:pointer;padding-block:var(--gap) }
.copper .editor ol { margin-top:0 }
.copper .editor h3 { font-size:1rem }
.copper svg.routing { cursor:crosshair }
.copper .substrate text { fill:#a6c5cc;font:16px ui-monospace,monospace }
.copper .substrate text.active { fill:#f1f5fc;font-weight:600 }
@media (max-width:500px) {
  .copper > .bar strong { display:none }
  dialog.copper > .bar button { padding-inline:.25rem;font-size:.8125rem }
}
@media (max-width:820px) {
  .copper .layout { grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) minmax(0,30dvh) }
  .copper section { padding:.5rem var(--inset) }
  .copper .nets,.copper .nets .stack { display:flex;align-items:center;gap:var(--gap);overflow:auto }
  .copper .nets .stack { margin:0;flex:1 }
  .copper .nets button { flex:none;width:auto;max-width:10rem }
  .copper input { flex:none;width:34% }
  .copper .editor .stack + .stack { border:0;margin:0;padding:0 }
  .copper .editor,.copper .details { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--inset);align-items:start }
  .copper .details > * { margin:0;padding:0;border:0 }
  .copper .details > * > * { min-width:0 }
}
`;
