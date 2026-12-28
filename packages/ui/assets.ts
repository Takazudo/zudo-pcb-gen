import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","87e60e1b709c65fcf6e88f0d3c39ac3bbef82a42a35190522ad6c3a8d532f65f"],
  ["offline.html","c545bf525b7c13e002ff7552b9ba5118a42089454c7341e0a3b915c51af842ed"],
  ["assets/styles-9a87f0fe.css","9a87f0fea5d5a15e247a1d60df11fc51c5d7b177359f270dfad2ce83727785ab"],
  ["assets/client/viewer-a1e5e2c4.js","a1e5e2c48100de46f996e6fdd075ee8a5f1991f64f2fbae6fac2cfc316650756"],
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
