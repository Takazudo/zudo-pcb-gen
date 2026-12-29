import test from "node:test";
import { execFileSync } from "node:child_process";

test("local tarballs, project validation, watch recovery and nested offline consumer", { timeout: 125000 }, () => {
  execFileSync(process.execPath, ["tools/verify-project.mjs", "--smoke"], {
    timeout: 120000, stdio: "inherit",
  });
});
