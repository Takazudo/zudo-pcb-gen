import assert from "node:assert/strict";
import test from "node:test";
import { preflightHierarchy } from "../../apps/viewer/src/features/schematic/hierarchy.ts";

// Synthetic metadata only. No schematic, netlist or evidence bytes are supplied.
function file(name: string, size = 1) {
  const forbidden = () => assert.fail("Preflight opened a file");
  return Object.freeze({ name, size, arrayBuffer: forbidden, text: forbidden, stream: forbidden, slice: forbidden });
}
const pcb = file("audio.rev2.kicad_pcb"), root = file("audio.rev2.kicad_sch");
const child = file("filter.kicad_sch"), net = file("audio.rev2.net"), receipt = file("audio.rev2.receipt.json");
const group = [pcb, root, child, net, receipt];
const MiB = 1024 * 1024;

function check(files: Parameters<typeof preflightHierarchy>[0], reason: string, sizes?: ArrayLike<number>) {
  const result = preflightHierarchy(files, sizes);
  assert.equal(result.ok, false);
  assert.equal(result.status, reason === "unsupported" ? "blocked" : "rejected");
  assert.equal(result.code, "viewer.hierarchy." + reason);
  assert.deepEqual(Object.keys(result).sort(), ["code", "message", "ok", "status"]);
  return result.message;
}

test("check the file count before indexing, copying or iterating the selection", () => {
  for (const length of [-1, 0, 1.5, 20, Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
    const selection = {
      length,
      get 0(): never { return assert.fail("Indexed an invalid selection"); },
      get [Symbol.iterator](): never { return assert.fail("Copied an invalid selection"); },
    };
    check(selection, "count");
  }
  check({ length: 1 }, "selection");
});

test("19 files and 16 distinct schematics reach only the unsupported result", () => {
  const files = [...group, ...Array.from({ length: 14 }, (_, i) => file("channel" + i + ".kicad_sch"))];
  const bounded = new Proxy(files, {
    get(target, key) {
      if (key === Symbol.iterator) assert.fail("Iterated the selection");
      return Reflect.get(target, key);
    },
  });
  assert.match(check(bounded, "unsupported"), /unverified/);
  check([...files, file("more.kicad_sch")], "count");
  check([...files.filter(f => f !== receipt), file("more.kicad_sch")], "sheets");
});

test("include every selected byte and enforce a separate receipt bound", () => {
  const rest = [root, child, net, receipt];
  check([file(pcb.name, 16 * MiB - 4), ...rest], "unsupported");
  check([file(pcb.name, 16 * MiB - 3), ...rest], "budget");
  check([...rest, file(pcb.name, 16 * MiB - 3)], "budget");
  check([pcb, root, child, net, file(receipt.name, 256 * 1024)], "unsupported");
  check([pcb, root, child, net, file(receipt.name, 256 * 1024 + 1)], "receipt");
  for (const size of [-1, 0, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    check([file(pcb.name, size), ...rest], "size");
});

test("independent byte counts must agree exactly and never establish provenance", () => {
  const measured = group.map(() => new Uint8Array(1).byteLength);
  check(group, "unsupported", measured);
  check(group, "size", measured.slice(1));
  check(group, "size", [...measured, 1]);
  for (let i = 0; i < group.length; i++) {
    for (const actual of [0, 2, 16 * MiB + 1, NaN]) check(group, "size", measured.with(i, actual));
  }
});

test("reject paths, unsafe names, aliases and duplicate resources without exposing paths", () => {
  for (const name of ["", ".kicad_sch", "a..b.kicad_sch", "CON.kicad_sch", "bad\n.kicad_sch",
    "a\0.kicad_sch", " a.kicad_sch", "mix.kicad_sch ", "å.kicad_sch", "a%2fb.kicad_sch",
    "../a.kicad_sch", "./a.kicad_sch", "dir/a.kicad_sch", "/a.kicad_sch",
    "C:\\a.kicad_sch", "\\\\share\\a.kicad_sch", "x".repeat(119) + ".kicad_sch"]) {
    const message = check([file(name)], "name");
    if (name) assert.ok(!message.includes(name));
  }
  for (const key of ["webkitRelativePath", "relativePath", "path"])
    check([pcb, root, { ...child, [key]: "nested/filter.kicad_sch" }, net, receipt], "name");
  for (const extra of [...group, file("FILTER.kicad_sch")]) check([...group, extra], "duplicate");
  check([...group, file("other.json")], "type");
  check([...group, file("other.net")], "netlist");
  check([...group, file("other.kicad_pcb")], "board");
  check([...group, file("other.receipt.json")], "receipt");
});

test("the exact expected receipt filename must fit the name bound", () => {
  const stem = "a".repeat(115);
  check([file(stem + ".kicad_pcb"), file(stem + ".kicad_sch"), child,
    file(stem + ".net"), file(stem + ".receipt.json")], "unsupported");
  check([file(stem + "b.kicad_pcb")], "name");
  check([file(stem + "b.receipt.json")], "name");
});

test("missing or wrong-stem netlist takes precedence over missing evidence, even with children", () => {
  for (const files of [[pcb, root], [root, child, pcb], [receipt, child, pcb, root],
    [child, file("other.net"), root, pcb], [pcb, root, child, file("Audio.rev2.net"), receipt]]) {
    assert.match(check(files, "netlist"), /Missing audio\.rev2\.net\..*KiCad vE S-expression.*same revision/);
  }
  check([root, child, net], "board");
  check([pcb, file("Audio.rev2.kicad_sch"), child, net], "root");
});

test("missing export evidence and unsupported hierarchy are distinct, fail-closed outcomes", () => {
  for (const files of [[pcb, child, net, root], [net, pcb, file("other.receipt.json"), child, root]])
    assert.match(check(files, "evidence"), /Missing audio\.rev2\.receipt\.json\..*export-time revision evidence/);
  check([pcb, root, net, receipt], "sheets");
  assert.match(check(group, "unsupported"), /Hierarchy import is unsupported/);
  assert.equal(check(group.toReversed(), "unsupported"), check(group, "unsupported"));
});
