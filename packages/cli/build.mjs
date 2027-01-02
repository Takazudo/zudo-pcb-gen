import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { assertCurrent, hash } from "./project.mjs";

const json = data => JSON.stringify(data, null, 2) + "\n";
const templates = ["index.html", "offline.html"];
const shared = ["mount.js", "viewer.css", "LICENSE.zfb.txt"];
const output = [...shared, ...templates, "view.json"];
const record = data => ({ bytes: Buffer.byteLength(data), sha256: hash(data) });
const inventory = (revision, assets) => json({ version: 1, generator: "@takazudo/zudo-pcb-gen@0.0.0", revision, assets });
const sri = value => "sha256-" + Buffer.from(hash(value), "hex").toString("base64");
const reference = '<script type="application/json" id="zpg-boot">{"src":"./view.json"}</script>';
export const boot = "boot(document.getElementById('viewer'),document.getElementById('zpg-boot'));";
export const embedded = data => JSON.stringify(data).replaceAll("<", "\\u003c");

export function viewerFiles() {
  const dir = dirname(fileURLToPath(import.meta.resolve("@takazudo/zudo-pcb-viewer/assets.json")));
  const read = name => readFileSync(join(dir, name), "utf8");
  const index = read("assets.json");
  // Same reviewed V inventory as packages/viewer/browser.test.ts.
  if (hash(index) !== "d9b81b67cc9a2d637ddc8ea0490e4ca8995024152e1a2e9b068b6f0ec7e167cf")
    throw Error("Unexpected viewer inventory");
  const { assets } = JSON.parse(index);
  return Object.fromEntries([...shared, ...templates].map(name => {
    const text = read(name);
    if (hash(text) !== assets[name].sha256) throw Error("Invalid viewer asset " + name);
    return [name, text];
  }));
}

function pages(view) {
  const files = viewerFiles();
  const data = files["view.json"] = view.version === 3 ? JSON.stringify(view) : json(view);
  const css = files["viewer.css"], js = files["mount.js"];
  files["offline.html"] = files["offline.html"].replace(reference,
    () => reference.replace('{"src":"./view.json"}', () => embedded({ data: view })));
  // Version relative URLs and require the bytes of this specific view. A
  // stale CDN response or interrupted copy must not show another revision.
  files["index.html"] = files["index.html"]
    .replace('<link rel="stylesheet" href="./viewer.css">', "")
    .replace('<div id="viewer"></div>', '<div id="viewer" role="status">Unavailable · Check site assets</div>')
    .replace(reference, "")
    .replace('import {boot} from "./mount.js";' + boot, () => `
const root = document.getElementById("viewer");
let url;
try {
  const [response, module, styles] = await Promise.all([
    fetch("./view.json?v=${hash(data)}", {cache:"no-store", integrity:"${sri(data)}"}),
    fetch("./mount.js?v=${hash(js)}", {integrity:"${sri(js)}"}),
    fetch("./viewer.css?v=${hash(css)}", {integrity:"${sri(css)}"})
  ]);
  if (!response.ok || !module.ok || !styles.ok) throw Error();
  const style = document.createElement("style");
  style.textContent = await styles.text();
  document.head.append(style);
  const data = await response.json();
  url = URL.createObjectURL(new Blob([await module.arrayBuffer()], {type:"text/javascript"}));
  const {mount} = await import(url);
  root.replaceChildren();
  mount(root, {height:"100dvh", data});
} catch {
  root.textContent = "Unavailable · Missing or stale assets";
} finally {
  if (url) URL.revokeObjectURL(url);
}`);
  const assets = Object.fromEntries(output.map(name => [name, record(files[name])]));
  files["assets.json"] = inventory(view.revision, assets);
  return files;
}

function verify(dir, expected) {
  const names = [...output, "assets.json"];
  const reject = () => { throw Error("Refusing unowned or modified output"); };
  if (!lstatSync(dir).isDirectory() || readdirSync(dir).length !== names.length) reject();
  const read = name => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > (name === "assets.json" ? 8192 : 64 * 1024 * 1024)) reject();
    return readFileSync(path);
  };
  const index = read("assets.json");
  if (expected && !index.equals(Buffer.from(expected))) reject();
  const assets = {};
  let revision;
  for (const name of output) {
    const file = read(name);
    if (name === "view.json") revision = JSON.parse(file).revision;
    assets[name] = record(file);
  }
  if (!index.equals(Buffer.from(inventory(revision, assets)))) reject();
  return index;
}

function discard(dir, names) {
  for (const name of names) unlinkSync(join(dir, name));
  rmdirSync(dir);
}

export async function build(root, input, view, signal) {
  const files = pages(view);
  const target = join(root.root, "dist");
  root.checkRoot();
  const transaction = mkdtempSync(join(root.root, ".zpg-build-"));
  const stage = join(transaction, "next"), backup = join(transaction, "prior");
  const written = [];
  mkdirSync(stage);
  let installed = false, moved = false;
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(stage, name), text, { flag: "wx" });
      written.push(name);
    }
    verify(stage, files["assets.json"]);
    const old = lstatSync(target, { throwIfNoEntry: false }) && verify(target);
    // Staging may finish in an I/O callback after this turn's poll. A
    // single immediate can therefore precede a queued SIGINT/SIGTERM.
    // Cross a full poll before entering the synchronous commit section.
    await setImmediate();
    await setImmediate();
    signal.throwIfAborted();
    root.checkRoot();
    // Keep the swap synchronous. Reverify the moved directory before
    // removing any previous bytes. Never recursively delete a target.
    if (old) {
      renameSync(target, backup);
      moved = true;
      verify(backup, old);
    }
    assertCurrent(root, input);
    if (lstatSync(target, { throwIfNoEntry: false })) throw Error("Output appeared during build");
    renameSync(stage, target);
    installed = true;
  } finally {
    if (!installed && moved) renameSync(backup, target);
    if (!installed) discard(stage, written);
    if (installed && moved) discard(backup, written);
    rmdirSync(transaction);
  }
}
