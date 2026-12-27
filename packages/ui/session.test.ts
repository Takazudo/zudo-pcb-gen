import test from "node:test";
import assert from "node:assert/strict";
import { browserProject, parseDrawing, Session, type Drawing } from "./project.ts";
import { objectId, projectId, type Result } from "../contracts/index.ts";
import { example } from "../../apps/viewer/src/demo.ts";

test("reject ambiguous or unusable projections", () => {
  const data = JSON.parse(example);
  for (const bad of [{version:2}, {nets:[data.nets[0],data.nets[0]]},
    {nets:[{...data.nets[0],pins:[{x:-1,y:1,label:"X"},data.nets[0].pins[0]]}]}])
    assert.throws(() => parseDrawing(JSON.stringify({...data,...bad})));
});

test("watch, stale recovery, removal, ignored late success and rejection, same-project reopen",async () => {
  let input = example;
  const reader = browserProject(projectId("sample"),async () => new TextEncoder().encode(input).buffer);
  const session = new Session();
  let update = () => {};
  let stops = 0;
  const deferred = pending<Result<Drawing>>();
  const late = pending<Result<Drawing>>();
  const project = { ...reader,
    watch(fn: () => void) { update = fn; return () => { stops++; }; },
    read: (ticket: Parameters<typeof reader.read>[0], signal: AbortSignal) =>
      ticket.sequence === 2 ? deferred.promise : ticket.sequence === 3 ? late.promise : reader.read(ticket, signal),
  };
  const first = session.open(project);
  assert.equal(session.status,"Loading…");
  await first;
  const original = session.snapshot!;
  session.selected = objectId("pulse");
  const slow = session.refresh();
  const fail = session.refresh();
  input = "{";
  const stale = pending<void>();
  session.changed = () => { if (session.status.startsWith("Stale")) stale.resolve(); };
  update();
  await stale.promise;
  assert.match(String(session.status), /Stale/);
  assert.equal(session.snapshot,original);
  input = example;
  await session.refresh();
  assert.equal(session.selected,"pulse");
  input = JSON.stringify({version:1,title:"Empty",nets:[]});
  await session.refresh();
  assert.equal(session.selected,undefined);
  assert.equal(String(session.status),"Selection removed");
  deferred.resolve({ok:true,snapshot:{...original,revision:{...original.revision,sequence:2}},diagnostics:[]});
  await slow;
  assert.equal(session.snapshot!.data.title,"Empty");
  await session.open(reader);
  late.reject(Error("late"));
  await fail;
  assert.equal(stops,1);
  assert.equal(String(session.status),"Current");
});

function pending<T>() {
  let resolve!: (value:T) => void;
  let reject!: (reason:unknown) => void;
  const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no; });
  return {promise,resolve,reject};
}
