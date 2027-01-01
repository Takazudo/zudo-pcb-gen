// These invariants hold before and after #82 to #86 are resolved. The open
// behavior itself is recorded by tools/dogfood-repro.mjs, never pinned here.
import assert from "node:assert/strict";
import test from "node:test";
import { cautions, changed, mistakes, separateBoards, type Input } from "./dogfood-examples.ts";
import { ProjectError } from "./check.ts";
import { compileProject, readProject, toView } from "./index.ts";

const compile = async ({ manifestBytes, resources }: Input) =>
  toView(await compileProject(await readProject(manifestBytes, resources)));

test("separate boards keep one circuit, board and sheet per ID", async () => {
  const view = await compile(separateBoards());
  assert.deepEqual(view.sheets.map(s => s.id), ["in", "out", "own"]);
  for (const [i, id] of ["in", "out", "own"].entries()) {
    const parts = view.parts.filter(p => p.board === id);
    assert.equal(parts.length, 5);
    assert.deepEqual(new Set(view.sheets[i]!.parts), new Set(parts.map(p => p.id)));
    assert.equal(parts.find(p => p.id === id + ":upper")!.value, (i + 1) + "k");
  }
});

test("the unchanged project compiles and every mistake is refused", async () => {
  await compile(changed(() => {}));
  for (const { name, change } of mistakes) await assert.rejects(compile(changed(change)), ProjectError, name);
});

test("each caution stays valid and keeps every net in one pad group", async () => {
  for (const { name, change } of cautions) {
    const view = await compile(changed(change));
    assert.ok(view.boards[0]!.nets.every(n => n.groups.length === 1), name);
  }
});
