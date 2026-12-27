import { execFileSync } from "node:child_process";
import test from "node:test";

test("3D viewer controls and stale recovery in the ZFB shell", {timeout:90000}, () => {
  execFileSync(process.execPath,["packages/scene/verify-viewer.mjs"],{stdio:"inherit",timeout:85000});
});
