import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chooseProject, type Bridge } from "./bridge.ts";
import { Session } from "../../packages/ui/project.ts";
import { example } from "../viewer/src/demo.ts";
import { objectId } from "../../packages/contracts/index.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fake() {
  let version = 0;
  let text = "\uFEFF" + example + "\r\n";
  let reads = 0;
  let changed = () => {};
  const closed: number[] = [];
  const bridge: Bridge = {
    async choose(onChange) { changed = onChange; return 8; },
    async read() { reads++; return [version, text]; },
    async generation() { return version; },
    async close(id) { closed.push(id); },
  };
  return { bridge, closed, count: () => reads, current: () => text,
    save(next: string) { text = next; version++; changed(); },
  };
}

function completed(session: Session) {
  return new Promise<void>(resolve => {
    session.changed = () => {
      if (!session.status.endsWith("…")) resolve();
    };
  });
}

test("hash exact input, coalesce saves and recover selection", { timeout: 5000 }, async () => {
  const f = fake();
  const session = new Session();
  await session.open((await chooseProject(f.bridge))!);
  assert.equal(session.snapshot?.origins[0]?.hash, createHash("sha256").update(f.current()).digest("hex"));
  session.selected = objectId("pulse");
  const initial = session.snapshot;
  const stale = completed(session);
  f.save("{");
  assert.equal(session.status, "Refreshing…");
  await stale;
  assert.match(session.status, /^Stale/);
  assert.equal(session.snapshot, initial);
  assert.equal(session.selected, "pulse");
  const recovered = completed(session);
  for (let i = 0; i < 20; i++) f.save(example.replace("PULSE", "R" + i));
  await recovered;
  assert.equal(f.count(), 3);
  assert.equal(session.selected, "pulse");
  assert.equal(session.snapshot?.data.nets.find(n => n.id === "pulse")?.name, "R19");
  const removed = completed(session);
  f.save(example.replace('"pulse"', '"replacement"'));
  await removed;
  assert.equal(session.selected, undefined);
  assert.equal(session.status, "Selection removed");
  session.dispose();
  assert.deepEqual(f.closed, [8]);
});

test("switch while an uncancellable read is pending, then ignore old events", { timeout: 5000 }, async () => {
  const f = fake(), next = fake(), s = new Session();
  const started = deferred<void>();
  const pending = deferred<[number, string]>();
  f.bridge.read = () => { started.resolve(); return pending.promise; };
  const first = s.open((await chooseProject(f.bridge))!);
  await started.promise;
  next.save(example.replace("Beacon", "Replacement"));
  await s.open((await chooseProject(next.bridge))!);
  const current = s.snapshot;
  assert.match(current!.data.title, /^Replacement/);
  f.save("{");
  pending.resolve([0, example]);
  await first;
  assert.equal(s.snapshot, current);
  assert.equal(s.status, "Current");
  assert.deepEqual(f.closed, [8]);
  s.dispose();
});

test("changed native generation cannot publish a parsed result", async () => {
  const f = fake(), s = new Session();
  f.bridge.generation = async () => 44;
  await s.open((await chooseProject(f.bridge))!);
  assert.equal(s.snapshot, undefined);
  assert.match(s.status, /^Invalid · Drawing changed/);
  s.dispose();
});
