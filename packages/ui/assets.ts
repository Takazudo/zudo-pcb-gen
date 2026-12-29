import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";

// Reviewed Linux build. Inspect changed bytes and inputs before updating.
const approved = new Map([
  ["index.html","9a0837a357f9734574f21660ae7285fb53170462053fa2742732311503333b87"],
  ["offline.html","2fa49137c0743a0751874c949a08b592fb4cc3aa8dcc6149149bfe8b91c646af"],
  ["assets/styles-a3681dcd.css","a3681dcdfd22417d82d9f6a2eb28ed4aaf4f3326b699b2cfc18be65a34b4c82e"],
  ["assets/client/viewer-ddee95b2.js","ddee95b27228e742a7d53a215fc0ea11461d7057bdffa7a599baf16b209ef658"],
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
