import { createHash } from "node:crypto";

export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// These are review decisions for the nonvisual build test only. The eventual
// viewer requires its own approved asset inventory and evidence.
export const approved = new Map([
  ["index.html", "348d96b2f277bda6719a063bec8aecd1fbe5f0b69d3369e39b194c8f72103c31"],
  ["assets/styles-295f2f2b.css", "295f2f2bfb98eb8d221049bf6eb82636438c9e11a93926d6e337ecf22ea847a2"],
  ["assets/client/probe-ad43e3b7.js", "ad43e3b7a3c70783722a5aba6f8a741ec6026ddbbf979c817440bb114e9233eb"],
  ["LICENSE.zfb.txt", "eafd48167bb9c706c9206200e08e03d5987e54c59547b6173332dbf686515dea"],
]);

export function verifyAssets(files) {
  if (files.size !== approved.size) throw new Error("Unexpected asset count");
  for (const [name, hash] of approved) {
    if (!files.has(name) || sha256(files.get(name)) !== hash) throw new Error("Unapproved asset bytes");
  }
}

const config = new Set([
  ".gitignore", ".github/workflows/verify.yml", "README.md", "package.json",
  "package-lock.json", "tsconfig.json", "tests/host/zfb.config.json", "apps/viewer/zfb.config.json",
  "apps/desktop/.gitignore", "apps/desktop/Cargo.lock", "apps/desktop/Cargo.toml",
  "apps/desktop/Tauri.toml", "apps/desktop/build.rs",
  "apps/desktop/src/lib.rs", "apps/desktop/src/main.rs",
]);

const fixture = /^(packages\/[\w-]+|apps\/viewer)\/fixtures\/([\w-]+\.(?:json|kicad_pcb|kicad_sch|kicad_sym|kicad_mod|kicad_pro|xml))$/;

export function checkInventory(files) {
  for (const [path, bytes] of files) {
    if (!fixture.test(path)) {
      checkSource(path, bytes);
      continue;
    }
    const [, owner, name] = fixture.exec(path);
    const inventory = files.get(owner + "/fixtures/inventory.json");
    if (!inventory) throw new Error("Missing synthetic inventory");
    let entries;
    try {
      entries = JSON.parse(inventory.toString("utf8"));
    } catch {
      throw new Error("Invalid fixture inventory");
    }
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      throw new Error("Expected fixture inventory object");
    }
    if (name === "inventory.json") {
      checkText(bytes);
      for (const item of Object.keys(entries)) {
        const target = owner + "/fixtures/" + item;
        if (item === name || !fixture.test(target) || !files.has(target)) {
          throw new Error("Stale fixture inventory");
        }
      }
    } else {
      checkText(bytes);
      const record = entries[name];
      if (record?.kind !== "synthetic" || record.sha256 !== sha256(bytes) ||
          typeof record.recipe !== "string" || !record.recipe.trim()) {
        throw new Error("Unreviewed fixture");
      }
    }
  }
}

export function checkSource(path, bytes) {
  if (!config.has(path) && !/^(?:packages|apps|docs|tests|tools)\/(?:[\w-]+\/)*[\w.-]+\.(?:md|ts|tsx|mjs|css)$/.test(path)) {
    throw new Error("Source path outside reviewed policy");
  }
  if (/(^|\/)(?:private|dist|node_modules|artifacts|coverage|public|target)(\/|$)/i.test(path)) {
    throw new Error("Reserved directory");
  }
  checkText(bytes);
}

function checkText(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (bytes.length > 256 * 1024 || text.includes("\0") ||
      /[A-Za-z0-9+/]{1024}|data:[^\s,]+;base64,|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) {
    throw new Error("Binary, oversized or embedded payload");
  }
}
