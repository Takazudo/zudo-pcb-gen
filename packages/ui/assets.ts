import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","5bbbe0d028c2f44f53227f8d8f9d382333edec540f419af5af1863b114347e21"],
  ["offline.html","211044fc90a57d2b286e56283554240207660f4acde9d6662d75a44078c46fa4"],
  ["assets/styles-9a87f0fe.css","9a87f0fea5d5a15e247a1d60df11fc51c5d7b177359f270dfad2ce83727785ab"],
  ["assets/client/viewer-88c29301.js","88c29301ba7ba5ef5d38f3cd62f48e1c2f492e81fe08eaa3b913886cc1b6ae9d"],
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
