import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const viewer = root + "../viewer/";
const zfb = root + "../../node_modules/@takazudo/zfb/";
mkdirSync(root + "target", { recursive: true });
using stage = mkdtempDisposableSync(root + "target/ui-");
const temp = stage.path + "/";
for (const dir of ["src", "pages"]) mkdirSync(temp + dir);
for (const file of ["pages/index.tsx", "zfb.config.json"]) copyFileSync(viewer + file, temp + file);

// Compose the original client entry in a fresh build directory. Rebase
// relative imports and bind the local picker to the existing open command.
// No browser source or checked viewer output is modified.
const shell = readFileSync(viewer + "src/viewer.client.tsx", "utf8");
if (!shell.includes("function open(project: Project)") || !shell.includes("const command = "))
  throw Error("Review desktop entry against the new viewer API");
writeFileSync(temp + "src/viewer.client.tsx",
  shell.replaceAll('from ".', 'from "../../../../viewer/src/.') +
  '\nimport { install } from "../../../install.ts";\ninstall(open, command("open"));\n');
execFileSync(process.execPath, [zfb + "bin/zfb.mjs", "build"], { cwd: temp, stdio: "inherit" });

const out = temp + "frontend/";
mkdirSync(out + "assets/client", { recursive: true });
const css = readFileSync(viewer + "src/viewer.css", "utf8");
const notice = readFileSync(zfb + "LICENSE", "utf8");
const html = readFileSync(temp + "dist/index.html", "utf8")
  .replace("</head>", () => "<!--" + notice + "--><style>" + css + "</style></head>");
const assets = [...html.matchAll(/(?:href|src)="\/(assets\/(?:styles-[a-f0-9]+\.css|client\/viewer-[a-f0-9]+\.js))"/g)];
if (assets.length !== 2) throw Error("Unexpected ZFB assets");
for (const [, path] of assets) copyFileSync(temp + "dist/" + path, out + path);
writeFileSync(out + "index.html", html);
// Preserve a prior build outside the directory embedded by Tauri.
if (existsSync(root + "dist")) renameSync(root + "dist", mkdtempSync(root + "target/previous-") + "/dist");
renameSync(out, root + "dist");
