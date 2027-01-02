// Records the current behavior behind the open consumer findings #82 to #86.
// A reproduced finding is a result, not a failure. Only a broken run exits 1.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { cautions, changed, mistakes, named, separateBoards, supplyNames } from "../packages/project/dogfood-examples.ts";
import { compileProject, readProject, toView } from "../packages/project/index.ts";

const rows=[];
// A note marks a request that the agreed fix deliberately leaves as it is.
const record=(issue,name,expected,observed,met,note)=>
  rows.push({issue,case:name,expected,observed,result:met?"expected":"reproduced",...(note && {note})});
const compile=async ({manifestBytes,resources})=>
  toView(await compileProject(await readProject(manifestBytes,resources)));
const attempt=async input=>{
  try { return {view:await compile(input)}; }
  catch (error) { if (!error.diagnostic) throw error; return {diagnostic:error.diagnostic}; }
};

for (const {name,wanted,change} of mistakes) {
  const {diagnostic}=await attempt(changed(change));
  if (!diagnostic) throw Error("Accepted invalid input · "+name);
  const said=[diagnostic.message,diagnostic.remedy].filter(Boolean).join(" ");
  const absent=wanted.filter(w=>!new RegExp("(?<![A-Za-z0-9])"+RegExp.escape(w)+"(?![A-Za-z0-9])").test(said));
  record(82,name,"Names "+wanted.join(", "),diagnostic.code+" · "+said+(absent.length?" · absent "+absent.join(", "):""),!absent.length);
}

const notice=d=>[d.severity,d.code,d.object].join(" ");
const baseline=(await compile(changed(()=>{}))).diagnostics.map(notice);
for (const {name,about,note,change} of cautions) {
  const extra=(await compile(changed(change))).diagnostics.filter(d=>!baseline.includes(notice(d)));
  // An unrelated or differently graded diagnostic does not resolve the finding.
  const met=extra.some(d=>d.severity==="warning" && about.some(id=>d.object.split(":").includes(id)));
  record(85,name,"A warning about "+about.join(" or "),extra.map(notice).join(", ") || "No notice",met,note);
}
for (const name of supplyNames) {
  const {view,diagnostic}=await attempt(named(name));
  // Accepting the input is not enough. The author's spelling has to survive.
  const shown=view?.nets.find(n=>n.sources.includes("stage:supply")).name;
  record(86,name,"Accepted and shown as "+name,diagnostic?diagnostic.code+" · "+diagnostic.message:"Shown as "+shown,shown===name);
}

const temp=mkdtempSync(join(tmpdir(),"dogfood-"));
let browser;
try {
  const pack=join(temp,"viewer");
  execFileSync(process.execPath,[fileURLToPath(new URL("pack-viewer.mjs",import.meta.url)),pack],{stdio:"ignore"});
  const executablePath=process.env.CHROME_BIN;
  browser=await chromium.launch(executablePath?{executablePath}:{});
  const open=async (data,options)=>{
    const page=await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route("**/*",route=>{
      const path=new URL(route.request().url()).pathname;
      if (path==="/mount.js") return route.fulfill({contentType:"text/javascript",body:readFileSync(join(pack,"mount.js"))});
      if (path==="/viewer.css") return route.fulfill({contentType:"text/css",body:readFileSync(join(pack,"viewer.css"))});
      if (path==="/") return route.fulfill({contentType:"text/html",
        body:'<link rel="stylesheet" href="/viewer.css"><div id="root"></div>'});
      return route.abort();
    });
    await page.goto("http://fixture.test/");
    await page.evaluate(async input=>{
      const {mount}=await import("/mount.js");
      mount(document.getElementById("root"),{...input,load:"eager"});
    },{data,...options});
    await page.locator(".zpg-stage > *").first().waitFor();
    return page;
  };
  const show=(page,view)=>page.locator(`nav [data-view="${view}"]`).click();
  const sheetOf=page=>page.getByLabel("Sheet",{exact:true}).inputValue();
  const partsOf=page=>page.locator(".zpg-stage [data-object]").evaluateAll(b=>b.map(x=>x.dataset.object));

  const data=await compile(separateBoards());
  for (const [label,options,pick] of [
    ["mount board:own",{board:"board:own"}],
    ["mount board:own with sheet own",{board:"board:own",sheet:"own"}],
    ["mount board:own with sheet own, then choose out",{board:"board:own",sheet:"own"},"out"],
  ]) {
    const page=await open(data,{...options,view:"schematic"});
    if (pick) await page.getByLabel("Board",{exact:true}).selectOption("board:"+pick);
    const board=pick ?? "own", scope=await page.locator(".zpg-viewer").getAttribute("data-scope");
    if (scope!=="board:"+board) throw Error("Unexpected scope "+scope);
    const sheet=await sheetOf(page);
    record(83,label+" · Schematic","Sheet "+board,"Scope "+scope+", sheet "+sheet,sheet===board,
      !options.sheet && !pick && "Stays by agreement. The initial sheet keeps its documented default");
    await show(page,"parts");
    const parts=await partsOf(page);
    record(83,label+" · Parts","Begins with "+board,parts.length+" parts, begins with "+parts[0],parts[0]?.startsWith(board+":"));
    await page.close();
  }

  const ids=["in","out","hit","own"], ordered=await compile(separateBoards(ids));
  const page=await open(ordered,{board:"board:in",view:"parts"});
  const boards=await page.getByLabel("Board",{exact:true}).locator("option").evaluateAll(o=>o.map(x=>x.value).filter(Boolean));
  record(83,"board list order",ids.join(", "),boards.map(b=>b.slice(6)).join(", "),boards.join()===ids.map(i=>"board:"+i).join(),
    "Not part of the agreed fix");
  // Read the order from the page and use the view only to name each ID.
  const shown=await partsOf(page), first=shown[0].split(":")[0];
  const refs=shown.filter(id=>id.startsWith(first+":")).map(id=>ordered.parts.find(p=>p.id===id).ref);
  if (shown.length!==ordered.parts.length || refs.length!==5) throw Error("Unexpected Parts list");
  const sorted=refs.toSorted((a,b)=>a.localeCompare(b,"en",{numeric:true}));
  record(83,"part order",sorted.join(", "),refs.join(", "),refs.join()===sorted.join(),"Not part of the agreed fix");
  await show(page,"pcb");
  await page.locator(".zpg-stage svg [data-kind=pad]").first().waitFor();
  const board=await page.locator(".zpg-viewer").getAttribute("data-scope");
  if (board!=="board:in") throw Error("Unexpected scope "+board);
  // Tooltips and accessible names exist already. Only drawn text labels a part.
  const drawn=await page.locator(".zpg-stage svg text").allTextContents();
  const parts=ordered.parts.filter(p=>p.board==="in");
  const labeled=parts.filter(p=>drawn.some(t=>t.split(/[^A-Za-z0-9.]+/).some(w=>w===p.ref || w===p.value)));
  record(84,"PCB view","Reference or value of "+parts.map(p=>p.ref).join(", "),
    drawn.length+" text elements, "+labeled.length+" of "+parts.length+" parts named",labeled.length===parts.length);
} finally {
  await browser?.close();
  rmSync(temp,{recursive:true,force:true});
}

if (process.argv.includes("--json")) console.log(JSON.stringify({node:process.version,rows},null,2));
else {
  for (const r of rows) console.log(`#${r.issue} ${r.result.padEnd(10)} ${r.case}\n    expected ${r.expected}\n    observed ${r.observed}${r.note?"\n    note     "+r.note:""}`);
  console.log(rows.filter(r=>r.result==="reproduced").length+" of "+rows.length+" cases reproduce an open finding");
}
