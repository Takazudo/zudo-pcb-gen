// Build the project-only browser entry with the same pinned ZFB and page
// template as the manual site. Only named, inventoried assets leave staging.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPortable } from "../packages/project/portable.ts";
import { readView } from "../packages/project/validate.ts";

const root=fileURLToPath(new URL("../",import.meta.url));
const read=file=>readFileSync(file,"utf8");
const json=data=>JSON.stringify(data,null,2)+"\n";
const runtime="boot(document.getElementById('viewer'),document.getElementById('zpg-boot'));";
const slot='<script type="application/json" id="zpg-boot">';
const reference='{"src":"./view.json"}';
const serialize=value=>JSON.stringify(value).replaceAll("<","\\u003c");

function bundle() {
  const temp=mkdtempSync(join(root,".zfb-viewer-"));
  try {
    const site=join(root,"apps/viewer");
    cpSync(join(site,"pages"),join(temp,"pages"),{recursive:true});
    cpSync(join(site,"zfb.config.json"),join(temp,"zfb.config.json"));
    mkdirSync(join(temp,"src"));
    writeFileSync(join(temp,"src/viewer.client.tsx"),
      'export {mount,boot} from "../../packages/viewer/mount.ts";\n');
    execFileSync(process.execPath,[join(root,"node_modules/@takazudo/zfb/bin/zfb.mjs"),"build"],{cwd:temp});
    const dist=join(temp,"dist");
    const html=read(join(dist,"index.html"));
    const script=/<script type="module" src="\/(assets\/client\/viewer-[a-f0-9]+\.js)"><\/script>/;
    const css=/<link rel="stylesheet" href="\/(assets\/styles-[a-f0-9]+\.css)">/;
    const entry=html.match(script)?.[1], wind=html.match(css)?.[1];
    const files=readdirSync(dist,{recursive:true,withFileTypes:true}).filter(d=>!d.isDirectory());
    const expected=["index.html","__zfb/routes.json",entry,wind];
    if (!entry || !wind || files.length!==expected.length || files.some(d=>!d.isFile() ||
      !expected.includes(join(d.parentPath,d.name).slice(dist.length+1)))) throw Error("Unexpected ZFB inventory");
    const js=read(join(dist,entry));
    if (!/export\{boot,mount\};?\s*$/.test(js) || /["'`]node:|Route RC|__TAURI__|process\.env|\/workspace\//.test(js))
      throw Error("Unexpected browser entry");
    const notice=read(join(root,"node_modules/@takazudo/zfb/LICENSE"));
    const style=read(join(root,"packages/viewer/viewer.css"));
    const page=html.replace(css,()=>'<link rel="stylesheet" href="./viewer.css"><!--'+notice+'-->')
      .replace("<body>",'<body style="margin:0">')
      .replace(script,()=>slot+reference+'</script><script type="module">import {boot} from "./mount.js";'+runtime+'</script>');
    return {"mount.js":js,"viewer.css":style,"LICENSE.zfb.txt":notice,"index.html":page,
      "offline.html":page.replace('<link rel="stylesheet" href="./viewer.css">',()=>"<style>"+style+"</style>")
        .replace('import {boot} from "./mount.js";',()=>js.replaceAll(/<\/script/gi,"<\\/script")+"\n")};
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}

export function packViewer(destination) {
  const files=bundle();
  const dir=destination ?? mkdtempSync(join(tmpdir(),"zpg-viewer-"));
  if (destination) mkdirSync(destination);
  const assets={};
  for (const [name,text] of Object.entries(files)) {
    writeFileSync(join(dir,name),text,{flag:"wx"});
    assets[name]={bytes:Buffer.byteLength(text),sha256:createHash("sha256").update(text).digest("hex")};
  }
  writeFileSync(join(dir,"assets.json"),json({version:1,assets}),{flag:"wx"});
  writeFileSync(join(dir,"package.json"),json({
    name:"@takazudo/zudo-pcb-viewer",version:"0.0.0",private:true,type:"module",
    exports:{"./mount":"./mount.js","./viewer.css":"./viewer.css","./assets.json":"./assets.json"},
  }),{flag:"wx"});
  return dir;
}

export function stageProject(dir, destination, input, options={}) {
  stage(dir, destination, readView(input), options);
}

export async function stagePortable(dir, destination, input, options={}) {
  stage(dir, destination, await readPortable(input), options);
}

function stage(dir, destination, data, options) {
  if ("data" in options || "src" in options) throw Error("Project owns the data source");
  mkdirSync(destination);
  const write=(name,contents)=>writeFileSync(join(destination,name),contents,{flag:"wx"});
  for (const name of ["mount.js","viewer.css","LICENSE.zfb.txt"]) write(name,read(join(dir,name)));
  write("view.json",data.version===3 ? JSON.stringify(data) : json(data));
  for (const [name,source] of [["index.html",{src:"./view.json"}],["offline.html",{data}]]) {
    const page=read(join(dir,name));
    if (!page.includes(slot+reference)) throw Error("Missing boot reference");
    write(name,page.replace(slot+reference,()=>slot+serialize({...options,...source})));
  }
}
if (process.argv[1]===fileURLToPath(import.meta.url)) console.log(packViewer(process.argv[2]));
