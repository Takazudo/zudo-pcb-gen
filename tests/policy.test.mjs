import test from "node:test";
import assert from "node:assert/strict";
import { checkInventory, checkSource, verifyAssets, approved, sha256 } from "../tools/policy.mjs";

const desktopFiles = [
  ".gitignore", "Cargo.lock", "Cargo.toml", "Tauri.toml", "build.rs", "src/lib.rs", "src/main.rs",
];

test("desktop proof admits only the reviewed native paths", () => {
  const text = Buffer.from("// synthetic");
  checkInventory(new Map(desktopFiles.map(name => ["apps/desktop/" + name, text])));

  for (const name of desktopFiles) {
    for (const prefix of ["apps/viewer/", "apps/desktop/sub/", "apps/desktop/../desktop/"]) {
      assert.throws(() => checkSource(prefix + name, text), /outside reviewed policy/);
    }
  }
  for (const name of [
    "src/other.rs", "main.rs", "cargo.toml", "config.toml", "other.lock", "Cargo.lock.bak",
    ".env", "drawing.json", "fixtures/inventory.json", "gen/schemas/desktop.json", "target/icon.png",
  ]) {
    assert.throws(() => checkSource("apps/desktop/" + name, text), /outside reviewed policy/);
  }
});

test("every desktop native path still applies the full source content checks", () => {
  const payloads = [
    Buffer.of(0), Buffer.alloc(256 * 1024 + 1, " "),
    Buffer.from("A".repeat(1024)), Buffer.from("data:text/plain;" + "base64,WA=="),
    Buffer.from("-----BEGIN TEST " + "PRIVATE KEY-----"),
  ];
  for (const name of desktopFiles) {
    const check = bytes => checkInventory(new Map([["apps/desktop/" + name, bytes]]));
    assert.throws(() => check(Buffer.of(255)), TypeError);
    for (const bytes of payloads) {
      assert.throws(() => check(bytes), /Binary, oversized or embedded payload/);
    }
  }
});

test("reject unapproved data files, public copy roots and encoded payloads", () => {
  const text = Buffer.from("export {}");
  for (const path of ["external.ts", "packages/example/design.json", "apps/viewer/public/payload.ts",
    "tests/image.png", "tests/private/data.ts", "docs/../tests/file.ts"]) {
    assert.throws(() => checkSource(path, text));
  }
  for (const bytes of [Buffer.of(0), Buffer.of(255), Buffer.from("X".repeat(1024))]) {
    assert.throws(() => checkSource("packages/example/index.ts", bytes));
  }
  checkSource("packages/example/index.ts", text);
});

test("asset approval requires exact membership and exact bytes", () => {
  const files = new Map(Array.from(approved.keys(), name => [name, Buffer.of(0)]));
  assert.throws(() => verifyAssets(files), /bytes/);
  files.set("extra.txt", Buffer.of(0));
  assert.throws(() => verifyAssets(files), /count/);
  assert.throws(() => verifyAssets(new Map()), /count/);
});

test("owned fixture inventory pins the exact bytes, origin and current file set", () => {
  const root = "packages/example/fixtures/";
  const bytes = Buffer.from('{"marker":23}');
  const item = { kind: "synthetic", recipe: "Handwritten test marker", sha256: sha256(bytes) };
  const files = new Map([[root + "demo.json", bytes]]);
  const authorize = record => files.set(root + "inventory.json", Buffer.from(JSON.stringify({ "demo.json": record })));
  assert.throws(() => checkInventory(files), /Missing/);
  authorize({ ...item, kind: "unknown" });
  assert.throws(() => checkInventory(files), /Unreviewed/);
  authorize(item);
  checkInventory(files);
  files.set(root + "demo.json", Buffer.from("{}"));
  assert.throws(() => checkInventory(files), /Unreviewed/);
  files.delete(root + "demo.json");
  assert.throws(() => checkInventory(files), /Stale/);
});
