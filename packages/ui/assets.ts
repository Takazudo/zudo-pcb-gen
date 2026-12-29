import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","b8633f2068a18cca212506e707f292f4485a31dac0d8739813ad78f70c252ff2"],
  ["offline.html","2300724ebf2ac9ef0d38e7271ff40605d09dd9db1caca7332795912221aff4e7"],
  ["assets/styles-a3681dcd.css","a3681dcdfd22417d82d9f6a2eb28ed4aaf4f3326b699b2cfc18be65a34b4c82e"],
  ["assets/client/viewer-8831f2da.js","8831f2da995156202aa171a603a1d3dc2284724c7c2a0a679958878be01ab45c"],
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
