import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "../packages/cli/project.mjs";
import { changed, mistakes } from "../packages/project/dogfood-examples.ts";

test("CLI invalid reports keep separate findings and name the author file", async () => {
  const {manifestBytes,resources}=changed(mistakes[8].change);
  resources.set("zpg.json",manifestBytes);
  const file="boards/front/board.json";
  const {report}=await inspect({bytes:resources,paths:new Map([["board:front",file]])});
  assert.equal(report.status,"invalid");
  assert.equal(report.diagnostics.length,2);
  assert.ok(report.diagnostics.every(d=>d.file===file && d.code==="board.layout" && d.remedy));
  assert.match(report.diagnostics[0].message,/tap/);
  assert.match(report.diagnostics[1].message,/feed/);
});
