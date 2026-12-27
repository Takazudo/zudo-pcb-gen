import { execFileSync } from "node:child_process";

// Use the same built documents and asset checks as the full viewer suite.
execFileSync(process.execPath,["--test","--test-name-pattern=scene","packages/ui/viewer.test.ts"],{stdio:"inherit"});
