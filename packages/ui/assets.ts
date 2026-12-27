import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","10c1df72e34518fbed5857746fbc9650fcc249dfee4c566f7d9ef6faef6ac5e2"],
  ["offline.html","eb508d985307ec50410cfde2f5fc608ffe623c93ec1cd53cafb20103987f8821"],
  ["assets/styles-9a87f0fe.css","9a87f0fea5d5a15e247a1d60df11fc51c5d7b177359f270dfad2ce83727785ab"],
  ["assets/client/viewer-b47eda25.js","b47eda25f15480e45e6436d741ef8c9fa5cd68592c1ad97bad4410c7d0f0ae44"],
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
