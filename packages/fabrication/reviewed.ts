// Fixed authorization for two reviewed synthetic recipes. Never infer approval
// from a filename, the editable inventory or hashes supplied by the caller.
import { createHash } from "node:crypto";
import { example } from "../board-generator/examples.ts";

export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const jsonHash = (value: unknown) => sha(JSON.stringify(value));
export type Recipe = "divider" | "parallel";

// SHA-256 of raw author bytes, JSON layout, ordered [name, hash] project
// files, and {provenance, incomplete, layout}. The last two fields come
// from the independently imported project revision and schematic identity.
const reviewed = {
  divider: Object.freeze({
    circuit: "e8b77e075500108a51ed4a2ba7f8c45038c24e5ff3db8e78ab215eda91e9edbb",
    layout: "758b1360915bef0e0f71a50bccadb907460bfee4d0b794359ab2c4b28b06ae7b",
    inputs: "a3b890d03561089df4cc8d270c3a8c2738e979b312f6accf73053d59246e49fa",
    route: "66e5e44b6776043c62fd13539debafb77d70721aa124c5975066143c74684a60",
    manifest: "6403e265bbeffd83890781f8e9104c6d0b70c873c2ef0a2607344339cad275f0",
    sheet: "/8a9ecd5e-d478-805f-ab0f-061e523e050c",
  }),
  parallel: Object.freeze({
    circuit: "deb4b82628246425294b7ccb42349588194b69b7aa21530141da812b1bec48db",
    layout: "5f0631b39de5f525b2b81220c5a301f22ceaaeff23e8788f37e25bd5fe1be747",
    inputs: "da7bf36813b87be126029751f3b084b9ffee3cec482dbd92f53d2bc9c1e7df66",
    route: "66d3e17d1b801432c9783c7dae77f3e43661ff3f0a09725e6f626e6096412e8e",
    manifest: "c2a5a86ddec536983c2de2d6600ee846ff4ed939ad049de31e95fe318cc2f072",
    sheet: "/553d3329-ba11-83ff-9dbd-cb577b0cffd2",
  }),
};

export function authorize(name: Recipe, source: ReturnType<typeof example>) {
  if (name !== "divider" && name !== "parallel") throw Error("Expected a reviewed fixture");
  const pin = reviewed[name];
  if (sha(source.circuit) !== pin.circuit || jsonHash(source.layout) !== pin.layout)
    throw Error("Unreviewed synthetic inputs");
  return pin;
}

export function reviewedSource(name: Recipe) {
  if (name !== "divider" && name !== "parallel") throw Error("Expected a reviewed fixture");
  const source = example(name);
  return { source, pin: authorize(name, source) };
}
