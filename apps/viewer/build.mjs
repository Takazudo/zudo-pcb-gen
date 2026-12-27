import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const read = file => readFileSync(root + file, "utf8");
execFileSync(process.execPath, [root + "../../node_modules/@takazudo/zfb/bin/zfb.mjs","build"],
  { cwd:root, stdio:"inherit" });
const notice = read("../../node_modules/@takazudo/zfb/LICENSE");
const css = read("src/viewer.css");
const html = read("dist/index.html").replace("</head>", () => "<!--"+notice+"--><style>"+css+"</style></head>");
const offline = html
  .replace(/<link rel="stylesheet" href="(\/assets\/styles-[\da-f]+.css)">/,
    (_, path) => "<style>"+read("dist"+path)+"</style>")
  .replace(/<script type="module" src="(\/assets\/client\/viewer-[\da-f]+.js)"><\/script>/,
    (_, path) => '<script type="module">'+read("dist"+path).replaceAll("</script","<\\/script")+"</script>");
if (offline.includes("/assets/") && /(?:src|href)="\/assets\//.test(offline)) throw Error("Incomplete inline build");
writeFileSync(root+"dist/index.html",html);
writeFileSync(root+"dist/offline.html",offline);
