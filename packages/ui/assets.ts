import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","bce11e8a727d4ea903f41d9c3e3c6c97af6ef5b52a3d237bdc5585206a52986d"],
  ["offline.html","39de03332b183a08a8e4721a533539d7fa1974bfc961c7c59afb8af227d332e5"],
  ["assets/styles-a3681dcd.css","a3681dcdfd22417d82d9f6a2eb28ed4aaf4f3326b699b2cfc18be65a34b4c82e"],
  ["assets/client/viewer-4ef73425.js","4ef73425c9ad89a3df6c467141490d097bc2b19efea1a9b37f99045011c86850"],
]);

export function verifyViewerAssets() {
  const root = "apps/viewer/dist/";
  const seen = new Set<string>();
  function inspect(prefix:string) {
    for (const entry of readdirSync(root+prefix,{withFileTypes:true})) {
      const name = prefix+entry.name;
      if (entry.isDirectory()) inspect(name+"/");
      else {
        assert.ok(entry.isFile());
        if (name==="__zfb/routes.json") continue;
        const hash = createHash("sha256").update(readFileSync(root+name)).digest("hex");
        assert.equal(hash, approved.get(name), "Unexpected viewer asset");
        seen.add(name);
      }
    }
  }
  inspect("");
  assert.equal(seen.size,approved.size);
}
