import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","0c1512d01e7f696e22d0ce9ebfabed7e7793fc49cdc31536bfb1df4e5c29f4f5"],
  ["offline.html","b932a38c42019080d70dfdda2310930e58cb2f3381443a8abd4a560216965e07"],
  ["assets/styles-a3681dcd.css","a3681dcdfd22417d82d9f6a2eb28ed4aaf4f3326b699b2cfc18be65a34b4c82e"],
  ["assets/client/viewer-587000dd.js","587000dd7ad65a83620bb7203e0699c165aef069e36697a0cb3c3fd6ecc0db04"],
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
