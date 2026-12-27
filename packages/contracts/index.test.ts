import test from "node:test";
import assert from "node:assert/strict";
import {
  clockwise, digest, indexObjects, isCurrent, mmToNm, nm, nmToMm,
  objectId, projectId, request, revision, sameRevision, sourceId, type Point,
} from "./index.ts";

test("decimal millimetres retain the least significant nm in both directions", () => {
  for (const [literal, value] of [
    ["0", 0], ["-0.000001", -1], ["2.300105", 2_300_105],
    ["9007199254.740991", Number.MAX_SAFE_INTEGER],
    ["-9007199254.740991", Number.MIN_SAFE_INTEGER],
  ] as const) {
    assert.equal(mmToNm(literal), value);
    assert.equal(nmToMm(nm(value)), literal);
  }
  assert.equal(nmToMm(mmToNm("-0.000000")), "0");
  assert.equal(nmToMm(mmToNm("3.100000")), "3.1");
});

test("sub-nm, unsafe and implicit numeric conversions fail", () => {
  for (const text of ["0.0000001", "9007199254.740992", " 1", "1e2", "1.", ".5", "00", "NaN"]) {
    assert.throws(() => mmToNm(text), RangeError);
  }
  for (const value of [Infinity, NaN, 1.1, 2 ** 53]) {
    assert.throws(() => nm(value));
    assert.throws(() => clockwise(value));
  }
});

test("frame and orientation are explicit", () => {
  assert.equal(clockwise(-90_000_000), 270_000_000);
  assert.equal(clockwise(720_000_000), 0);
  const sheet: Point<"sheet"> = { frame: "sheet", x: nm(0), y: nm(100) };
  const onBoard = (point: Point<"board">) => point.y;
  if (false) {
    // @ts-expect-error Sheet coordinates must pass through an explicit transform.
    onBoard(sheet);
  }
  assert.equal(onBoard({ frame: "board", x: nm(0), y: nm(-100) }), -100);
});

test("IDs survive label changes and ordering, duplicates fail closed", () => {
  const a = { id: objectId("part:alpha"), label: "A" };
  const b = { id: objectId("part:beta"), label: "B" };
  const renamed = { ...a, label: "B" };
  assert.equal(indexObjects([b, renamed]).get(a.id), renamed);
  assert.throws(() => indexObjects([a, renamed]), /Duplicate/);
  for (const invalid of ["", ".", "../secret", "a/b", "a b", "a".repeat(129)]) {
    assert.throws(() => sourceId(invalid));
  }
  assert.throws(() => digest("A".repeat(64)));
  assert.throws(() => digest("a".repeat(63)));
});

test("stale work cannot match a later request, switch or reopen", () => {
  const first = request(projectId("synthetic"), 1, 7);
  const revision = { ...first, manifest: digest("1".repeat(64)) };
  assert.equal(isCurrent(first, revision), true);
  assert.equal(sameRevision(revision, { ...revision }), true);
  assert.equal(sameRevision(revision, { ...revision, manifest: digest("2".repeat(64)) }), false);
  for (const next of [
    request(first.project, 1, 8), request(first.project, 2, 7), request(projectId("other"), 1, 7),
  ]) assert.equal(isCurrent(next, revision), false);
  assert.throws(() => request(first.project, 1, -1));
  assert.throws(() => request(first.project, 2 ** 53, 1));
});

test("manifest is byte-sensitive, ordered by ID, independent of read completion", async () => {
  const ticket = request(projectId("sample"), 0, 0);
  const a = { source: sourceId("one"), hash: digest("a".repeat(64)), format: "json", formatVersion: "1" };
  const b = { ...a, source: sourceId("two"), hash: digest("b".repeat(64)) };
  const first = await revision(ticket, [b, a]);
  assert.equal(first.manifest, "80f8af8409f738af7ab1c129d52f9ab5f11e94cfbadba8441d26bdc48d93335a");
  assert.deepEqual(await revision(ticket, [a, b]), first);
  assert.notEqual((await revision(ticket, [a, { ...b, hash: a.hash }])).manifest, first.manifest);
  await assert.rejects(revision(ticket, [a, { ...b, source: a.source }]), /Duplicate/);
});
