import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","bcf47938e9c22e383bc77ed394f709209be1182656b16141d00cbf7b71ac7e05"],
  ["offline.html","090f6e36055e0cf5374eba52c135c991caeac68f4508e7304876f1dca13d6e1c"],
  ["assets/styles-a3681dcd.css","a3681dcdfd22417d82d9f6a2eb28ed4aaf4f3326b699b2cfc18be65a34b4c82e"],
  ["assets/client/viewer-0973ac36.js","0973ac36f8bd47db0f58889a671147f6b6d88ba4481c37ac718d7952bedd7ccf"],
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
