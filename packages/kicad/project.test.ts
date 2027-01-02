import assert from "node:assert/strict";
import test from "node:test";
import { projectId, request } from "../contracts/index.ts";
import { importProject, parse, previewValue, netlist, compareTerminals } from "./index.ts";
import { encode } from "./model.ts";

// Original test cells, unrelated to any real design. The repeated sheet
// contains one connector. The board corner uses an off-axis local pad.
const ticket = request(projectId("cells"), 2, 3);
const id = (i: number) => "10301a23-0094-4482-a124-" + String(i).padStart(12, "0");
const root = `(kicad_sch (version 20260306) (uuid ${id(1)})
  (sheet (uuid ${id(2)}) (property "Sheetfile" "cell.kicad_sch"))
  (sheet (uuid ${id(3)}) (property "Sheetfile" "cell.kicad_sch")))`;
const cell = `(kicad_sch (version 20250114) (uuid ${id(4)})
  (symbol (uuid ${id(5)}) (lib_id "Local:Contact") (at 8 15 90) (property "Reference" "J?")
    (instances (project "ports"
      (path "/${id(1)}/${id(2)}" (reference "J7") (unit 1))
      (path "/${id(1)}/${id(3)}" (reference "J8") (unit 1)))))
  (label "Sense" (at 7 12 0) (uuid ${id(6)}))
  (wire (pts (xy 7 12) (xy 8 12)) (uuid ${id(7)})))`;
const board = `# β\r
(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
  (footprint "Local:Contact" (uuid ${id(8)}) (layer "B.Cu") (at -3 12 90)
    (property "Reference" "J7") (property "Value" "Ö")
    (vendor_data (revision "v1") (payload "a (b)"))
    (pad "A" smd rect (uuid ${id(9)}) (at 2 -0.500001 90) (size 2 1) (layers "B.Cu") (net "007")))
  (arc (start 1 2) (mid 2 3) (end 3 2) (width 0.11) (layer "B.Cu") (net "007") (uuid ${id(10)}))
  (zone (layer "F.Cu") (net "007") (uuid ${id(11)})
    (filled_polygon (layer "F.Cu") (pts (xy 0 1) (xy 1 1) (xy 1 0)))))\r\n`;
const fixture = () => new Map([
  ["ports.kicad_pro", encode('{"meta":{"version":1},"extensions":{"test":true}}')],
  ["ports.kicad_sch", encode(root)], ["cell.kicad_sch", encode(cell)], ["ports.kicad_pcb", encode(board)],
  ["sym-lib-table", encode('(sym_lib_table (version 7) (lib (name "Local") (type KiCad) (uri "${KIPRJMOD}/symbols.kicad_sym")))')],
  ["symbols.kicad_sym", encode('(kicad_symbol_lib (version 20251024) (symbol "Contact"))')],
  ["fp-lib-table", encode('(fp_lib_table (version 7) (lib (name "Local") (type KiCad) (uri "Parts.pretty")))')],
  ["Parts.pretty/Contact.kicad_mod", encode('(footprint "Contact" (version 20260206))')],
]);
async function read(files = fixture()) {
  const r = await importProject(ticket, "ports", files);
  assert(r.ok, JSON.stringify(r.diagnostics));
  return r.snapshot;
}

test("reused sheets have distinct IDs, references, paths and library definitions", async () => {
  const { data } = await read();
  const [a, b] = data.sheets.flatMap(s => s.symbols);
  assert(a && b && a.id && b.id);
  assert.deepEqual([a.reference, b.reference], ["J7", "J8"]);
  assert.notEqual(a.id, b.id);
  assert.equal(a.uuid, b.uuid);
  assert.equal(a.definition?.tag, "symbol");
  assert.equal(data.libraries[1]?.members.get("Contact")?.tag, "footprint");
  assert.equal(data.sheets[1]?.wires[0]?.points[0]?.x, 7_000_000);
  const edited = await read(fixture().set("cell.kicad_sch", encode(cell.replace("J7", "K8"))));
  assert.equal(edited.data.sheets[1]?.symbols[0]?.id, a.id);
  const external = await read(fixture().set("sym-lib-table", encode(
    '(sym_lib_table (version 7) (lib (name "Local") (type KiCad) (uri "/elsewhere/lib")))')));
  assert.equal(external.data.sheets[1]?.symbols[0]?.definition, undefined);
});

test("exact original bytes survive mutation of input, output and a targeted preview", async () => {
  const source = fixture(), key = "ports.kicad_pcb";
  const pending = read(source);
  source.get(key)!.fill(0);
  const { data, revision } = await pending;
  const bytes = data.original(key);
  assert.deepEqual(bytes, encode(board));
  const pad = data.board!.footprints[0]!.pads[0]!;
  assert.deepEqual(pad.centre, { frame: "board", x: -3_500_001, y: 10_000_000 });
  assert.equal(pad.angle, 270_000_000);
  assert.equal(pad.net, "007");
  assert.equal(data.board!.traces[0]?.mid?.x, 2_000_000);
  assert.equal(data.board!.zones[0]?.fills[0]?.points.length, 3);
  const [start, end] = pad.origin.span!;
  assert.equal(new TextDecoder().decode(bytes.slice(start, end)), board.match(/\(pad .*?\(net "007"\)\)/)![0]);
  const next = 'a"b\\c';
  const preview = previewValue(bytes, id(8), next);
  assert.deepEqual(preview, encode(board.replace('"Ö"', JSON.stringify(next))));
  const after = await read(fixture().set(key, preview));
  assert.equal(after.data.board?.footprints[0]?.value, next);
  assert.notEqual(after.revision.manifest, revision.manifest);
  assert.equal(after.data.board?.footprints[0]?.pads[0]?.id, pad.id);
  bytes.fill(0);
  assert.deepEqual(data.original(key), encode(board));
  assert.throws(() => previewValue(encode(board), id(10), "bad"));
  assert.throws(() => previewValue(encode(board.replace("20260206", "20990101")), id(8), "bad"));
  const v3 = await read(fixture().set("ports.kicad_pro", encode('{"meta":{"version":3}}')));
  assert.equal(v3.origins.find(o => o.format === "kicad_pro")?.formatVersion, "3");
});

test("legacy codes, repeated physical pads and independent netlist terminals", async () => {
  const pad = '(pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (net 9 "S"))';
  const pcb = `(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal)) (net 9 "S")
    (footprint "Pair" (at 1 1) (layer "F.Cu") (property "Reference" "X2") ${pad} ${pad})
    (segment (start 0 1) (end 1 1) (width 0.21) (net 9) (layer "F.Cu"))
    (via (at 1 1) (layers "F.Cu" "B.Cu") (net 9) (drill 0.2) (size 0.45)))`;
  const r = await importProject(ticket, "ports", new Map([["ports.kicad_pcb", encode(pcb)]]));
  assert(r.ok && r.snapshot.data.board);
  const layout = r.snapshot.data.board;
  assert.equal(layout.vias[0]?.drill?.width, 200_000);
  assert.equal(layout.traces[0]?.net, "S");
  assert.equal(layout.footprints[0]?.pads.length, 2);
  assert.equal(layout.vias[0]?.id, null);
  assert(r.diagnostics.some(d => d.code === "kicad.identity"));
  const exported = '(export (version "E") (components (comp (ref X2) (value C) (sheetpath (tstamps "/")))) (nets (net (name S) (node (ref X2) (pin "1")))))';
  assert.deepEqual(compareTerminals(layout, netlist(encode(exported))), { missing: [], extra: [] });
  const wrong = netlist(encode(exported.replace("name S", "name T")));
  assert.deepEqual(compareTerminals(layout, wrong), { missing: ['["X2","1","T"]'], extra: ['["X2","1","S"]'] });
});

test("malformed, incomplete, ambiguous and unsupported inputs never publish snapshots", async () => {
  for (const [key, bad] of [
    ["ports.kicad_pcb", board.replace("20260206", "20381201")],
    ["ports.kicad_pcb", board.replace(id(9), id(8))],
    ["ports.kicad_pcb", board.replace("0.11", "0.0000001")],
    ["ports.kicad_pro", '{"meta":{"version":2}}'],
    ["ports.kicad_sch", root.replace("cell.", "ports.")],
    ["ports.kicad_sch", root.replace("cell.", "../cell.")],
    ["ports.kicad_sch", root.replace("cell.", "missing.")],
    ["cell.kicad_sch", cell.slice(0, -1)],
    ["cell.kicad_sch", cell.replace(id(3), id(2))],
  ] as const) {
    const result = await importProject(ticket, "ports", fixture().set(key, encode(bad)));
    assert(!result.ok && !("snapshot" in result));
    assert.equal(result.diagnostics[0].severity, "error");
  }
  for (const text of ['(a "foo)', "(a))", "(a) (b)", "(", "(x ".repeat(130) + ")".repeat(130)]) {
    assert.throws(() => parse(encode(text)));
  }
  assert.throws(() => parse(Uint8Array.of(40, 120, 255, 41)));
});

test("each numbered copper pad contributes to parity, even when its net is absent", async () => {
  const logical = netlist(encode('(export (version E) (components (comp (ref X1) (value Pair) (sheetpath (tstamps "/")))) (nets (net (name N) (node (ref X1) (pin 1)))))'));
  async function compare(nets: string[]) {
    const pads = nets.map((net, i) => `(pad "1" smd rect (at ${i} 0) (size 1 1) (layers "F.Cu") ${net && '(net "' + net + '")'})`);
    const pcb = `(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal))
      (footprint "Pair" (at 0 0) (layer "F.Cu") (property "Reference" "X1")
        ${pads.join(" ")}
        (pad "" smd rect (at 4 0) (size 1 1) (layers "F.Cu"))
        (pad "1" np_thru_hole circle (at 5 0) (size 1 1) (layers "*.Cu"))
        (pad "1" smd rect (at 6 0) (size 1 1) (layers "F.Paste"))))`;
    const result = await read(new Map([["ports.kicad_pcb", encode(pcb)]]));
    return compareTerminals(result.data.board!, logical);
  }
  assert.deepEqual(await compare(["N", "N"]), { missing: [], extra: [] });
  assert.deepEqual(await compare(["N", "M"]), { missing: [], extra: ['["X1","1","M"]'] });
  for (const order of [["N", ""], ["", "N"]]) {
    assert.deepEqual(await compare(order), { missing: [], extra: ['["X1","1",""]'] });
  }
});

function renamedLibrary() {
  const files = fixture();
  files.set("Parts.pretty/Renamed.kicad_mod", files.get("Parts.pretty/Contact.kicad_mod")!);
  files.delete("Parts.pretty/Contact.kicad_mod");
  return files;
}

test("footprint lookup uses the member filename and diagnoses the missing board member", async () => {
  const result = await importProject(ticket, "ports", renamedLibrary());
  assert(result.ok);
  const { libraries, board } = result.snapshot.data;
  assert.deepEqual([...libraries[1]!.members.keys()], ["Renamed"]);
  const warning = result.diagnostics.find(d => d.code === "kicad.footprint");
  assert.equal(warning?.severity, "warning");
  assert.equal(warning?.object, board!.footprints[0]!.id);
  assert.deepEqual(warning?.origin, board!.footprints[0]!.origin);
});

test("distinct member filenames may share internal names without aliasing", async () => {
  const files = renamedLibrary();
  files.set("Parts.pretty/Also.Renamed.kicad_mod", files.get("Parts.pretty/Renamed.kicad_mod")!);
  files.set("ports.kicad_pcb", encode(board.replace("Local:Contact", "Local:Also.Renamed")));
  const result = await importProject(ticket, "ports", files);
  assert(result.ok);
  assert.deepEqual([...result.snapshot.data.libraries[1]!.members.keys()].sort(), ["Also.Renamed", "Renamed"]);
  assert(!result.diagnostics.some(d => d.code === "kicad.footprint"));
});

test("schematic footprint references require a supplied member even with a populated library", async () => {
  const files = fixture();
  files.set("cell.kicad_sch", encode(cell.replace("(lib_id", '(property "Footprint" "Local:Absent") (lib_id')));
  const result = await importProject(ticket, "ports", files);
  assert(result.ok);
  const affected = result.diagnostics.filter(d => d.code === "kicad.footprint").map(d => d.object);
  assert.deepEqual(affected, result.snapshot.data.sheets.flatMap(s => s.symbols.map(p => p.id)));
});

const parentUri = '${KIPRJMOD}/../../Parts.pretty';
const alias = {uri:parentUri,target:"Parts.pretty"};
function externalTable(extra = "") {
  const files = fixture();
  files.set("fp-lib-table",encode(`(fp_lib_table (version 7)
    (lib (name Local) (type KiCad) (uri "${parentUri}")) ${extra})`));
  files.set("Copy.pretty/Contact.kicad_mod",files.get("Parts.pretty/Contact.kicad_mod")!);
  return files;
}

test("parent-relative libraries require explicit virtual bindings pinned to one snapshot", async () => {
  const files = externalTable();
  const warnings = (r:Awaited<ReturnType<typeof importProject>>) =>
    r.diagnostics.map(d=>d.code).filter(c=>c==="kicad.library" || c==="kicad.footprint");
  const plain = await importProject(ticket,"ports",files);
  assert(plain.ok);
  assert.deepEqual(warnings(plain),["kicad.library","kicad.footprint"]);
  assert.deepEqual(warnings(await importProject(ticket,"ports",fixture())),[]);
  const bindings = [{...alias}];
  const pending = importProject(ticket,"ports",files,{libraryAliases:bindings});
  bindings[0]!.target = "Copy.pretty";
  const bound = await pending;
  const copy = await importProject(ticket,"ports",files,{libraryAliases:bindings});
  assert(bound.ok && copy.ok);
  assert.deepEqual(warnings(bound),[]);
  assert.deepEqual(warnings(copy),[]);
  assert.notEqual(plain.snapshot.revision.manifest,bound.snapshot.revision.manifest);
  assert.notEqual(copy.snapshot.revision.manifest,bound.snapshot.revision.manifest);
  assert.deepEqual(bound.snapshot.data.original("fp-lib-table"),files.get("fp-lib-table"));
  assert.equal(bound.snapshot.data.libraries[1]!.uri,parentUri);
  assert.equal(bound.snapshot.data.libraries[1]!.members.get("Contact"),
    bound.snapshot.data.documents.get("Parts.pretty/Contact.kicad_mod")!.root);
  const again = await importProject(ticket,"ports",files,{libraryAliases:[]});
  assert(again.ok);
  assert.deepEqual(again.snapshot.revision,plain.snapshot.revision);
});

test("reject unsafe, unresolved, ambiguous or shadowing library aliases", async () => {
  const invalid = ["../Parts.pretty","/Parts.pretty","C:\\Parts.pretty","./Parts.pretty",
    "${KIPRJMOD}/Parts.pretty","Missing.pretty","symbols.kicad_sym"];
  for (const target of invalid)
    assert.equal((await importProject(ticket,"ports",externalTable(),{libraryAliases:[{...alias,target}]})).ok,false);
  const ambiguous = externalTable(`(lib (name Other) (type KiCad) (uri "${parentUri}"))`);
  assert.equal((await importProject(ticket,"ports",ambiguous,{libraryAliases:[alias]})).ok,false);
  assert.equal((await importProject(ticket,"ports",externalTable(),{libraryAliases:[alias,alias]})).ok,false);
  for (const uri of ["Parts.pretty",parentUri+"x"])
    assert.equal((await importProject(ticket,"ports",fixture(),{libraryAliases:[{...alias,uri}]})).ok,false);
});

test("symbol and footprint aliases bind independently of option order", async () => {
  const files = externalTable();
  const symbol = {uri:'${KIPRJMOD}/../shared/symbols.kicad_sym',target:"symbols.kicad_sym"};
  files.set("sym-lib-table",encode(`(sym_lib_table (version 7)
    (lib (name Local) (type KiCad) (uri "${symbol.uri}")))`));
  const first = await importProject(ticket,"ports",files,{libraryAliases:[alias,symbol]});
  const second = await importProject(ticket,"ports",files,{libraryAliases:[symbol,alias]});
  assert(first.ok && second.ok);
  assert.equal(first.snapshot.data.sheets[1]!.symbols[0]!.definition?.tag,"symbol");
  assert.deepEqual(first.snapshot.revision,second.snapshot.revision);
});
