import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","f6bc575f12604dc458b1676ff60a80c266b39b2c112d561fe24ee61fc7d1656e"],
  ["offline.html","ac5e6521499e5bbd674cbc9cb50e28fe2913cbff304463bc449a815eae8acaf0"],
  ["assets/styles-9a87f0fe.css","9a87f0fea5d5a15e247a1d60df11fc51c5d7b177359f270dfad2ce83727785ab"],
  ["assets/client/viewer-0c166ada.js","0c166ada58957a0d064bf95a113296cae96c405e6bcc311b3318f7320635a2ab"],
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
