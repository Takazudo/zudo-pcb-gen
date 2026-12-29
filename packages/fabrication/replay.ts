// Recreate the expectations without consulting the package or its receipt.
// Match the two synthetic runs in verify-native.ts. No native execution.
import { checkBuild, profileDigest } from "./evidence.ts";
import { verify, type Context, type Files, type Receipt } from "./package.ts";
import { prepare, type Recipe } from "./recipes.ts";

export async function prepareReplay(name: Recipe, version: string, build: string) {
  checkBuild(version, build);
  const mode = name === "divider" ? "economic" : "bare";
  const { digest, incomplete } = await prepare(name);
  if (incomplete.length) throw Error("Incomplete reference route");
  const current: Context = { mode, version, build, route: digest, profile: profileDigest(mode) };
  // Read bytes synchronously after preparing the context. The caller must
  // supply a separately retained receipt, never reconstruct it from files.
  return (receipt: Receipt | Omit<Receipt, "build">, files: Files) => verify(receipt, current, files);
}
