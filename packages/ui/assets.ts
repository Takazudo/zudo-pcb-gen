import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","13173dff689072f00ac49cc98b61d78206aad35db1d79e6501c9b2f817d0af5a"],
  ["offline.html","54805ea0822c944c33580ce9171c6e08dfee8bd766f0f5626824a8e4d7fab087"],
  ["assets/styles-9a87f0fe.css","9a87f0fea5d5a15e247a1d60df11fc51c5d7b177359f270dfad2ce83727785ab"],
  ["assets/client/viewer-c67947a7.js","c67947a7b10f044831d2a46031a1b6bedb0642e0f9b3f44df2f826ee663b77cb"],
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
