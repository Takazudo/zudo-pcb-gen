import assert from "node:assert/strict";
import test from "node:test";
import { request, projectId, sourceId, objectId } from "../contracts/index.ts";
import { accept, at, parse } from "./check.ts";
import { changed, mistakes, type Input } from "./dogfood-examples.ts";
import { compileProject, readProject, ProjectError } from "./index.ts";

const build = async ({manifestBytes,resources}: Input) => compileProject(await readProject(manifestBytes,resources));

test("author diagnostics identify all nine fixture mistakes and their resources", async () => {
  await build(changed(()=>{}));
  const cases = [
    ["manifest", /\$\.sheets\[0\]\.title.*ERROR, the distance/],
    ["board:front", /\$\.placements\[0\]\.at\[0\].*decimal mm string.*5\.5/],
    ["board:front", /\$\.segments\[0\].*feed.*orthogonal/],
    ["board:front", /\$\.placements\[1\]\.clockwise.*upper.*45/],
    ["board:front", /west.*middle.*extra.*ground.*F\.Cu.*x=120, y=71/],
    ["circuit:divider", /\$\.components\[0\]\.value.*4\.7k/],
    ["circuit:divider", /\$\.nets\[2\]\.terminals.*2 to 64/],
    ["circuit:divider", /\$\.nets\[2\]\.id.*lower.*\$\.components\[1\]\.id/],
    ["board:front", /tap.*outside.*\n.*feed.*orthogonal/],
  ] as const;
  assert.equal(mistakes.length,cases.length);
  for (const [i,{change,name}] of mistakes.entries()) {
    const [source,pattern]=cases[i]!;
    await assert.rejects(build(changed(change)), error=>{
      assert.ok(error instanceof ProjectError);
      assert.match(error.message,pattern,name);
      assert.equal(error.diagnostic.message,error.message);
      assert.equal(error.diagnostics.length,i===8?2:1);
      for (const d of error.diagnostics) {
        assert.equal(d.origin?.source,source);
        assert.match(d.message,/^\$/);
        if (d.code!=="project.invalid") assert.ok(d.remedy);
      }
      return true;
    });
  }
});

test("field paths use decoded keys, actual array indices and safe previews", async ()=>{
  assert.throws(()=>parse(String.raw`{"placements":[null,true,"x",{"\u0061t":["5",1e3]}]}`,"board-layout"),
    /placements\[3\]\.at\[1\].*1e3/);
  assert.throws(()=>parse(String.raw`{"placements":[{"at":[],"\u0061t":[]}]}`),/placements\[0\]\.at.*Duplicate/);
  assert.throws(()=>parse('{"private":{"at":[23.456]}}',"board-layout"),
    e=>e instanceof ProjectError && !/private|23.456|decimal mm/.test(e.message));
  assert.throws(()=>parse('{"placements":[{"at":[1.5]}]}'),/Expected safe integer/);
  assert.throws(()=>parse('{"private":"secret","x":!}'),e=>e instanceof ProjectError && !/secret|private/.test(e.message));
  await assert.rejects(build(changed(d=>{d.layout.placements[0]!.at=[3,"2"];})),/at\[0\].*decimal mm string.*3/);
  await assert.rejects(build(changed(d=>{d.layout.placements[0]!.component="missing";})),/placements\[0\]\.component.*Unknown.*missing/);
  await assert.rejects(build(changed(d=>{d.layout.placements.push(d.layout.placements[0]!);})),/placements\[5\]\.component.*Repeated.*input/);
  await assert.rejects(build(changed(d=>{d.circuit.nets[0]!.name="BAD NAME";})),e=>
    e instanceof ProjectError && !!e.diagnostic.remedy && e.message.includes(e.diagnostic.remedy));
});

test("transport preserves structured details and fills only missing origins",async ()=>{
  const {manifestBytes,resources}=changed(()=>{});
  const {origins}=await readProject(manifestBytes,resources);
  const origin={...origins[0]!,source:sourceId("a"),span:[1,4] as const};
  const d={severity:"error",code:"example",message:"Bad field",remedy:"Try again",object:objectId("example")} as const;
  await assert.rejects(at(origins[1]!,()=>accept({ok:false,request:request(projectId("test"),0,0),
    diagnostics:[{...d,origin},d]})),e=>{
    assert.ok(e instanceof ProjectError);
    assert.deepEqual(e.diagnostics,[{...d,origin},{...d,origin:origins[1]}]);
    return true;
  });
});


test("each independent error keeps its own remedy",async ()=>{
  await assert.rejects(build(changed(d=>{
    d.layout.placements.pop();
    mistakes[2]!.change(d);
  })),e=>{
    assert.ok(e instanceof ProjectError);
    assert.equal(e.diagnostics.length,2);
    assert.match(e.diagnostics[0].remedy!,/placement per component/);
    assert.match(e.diagnostics[1]!.message,/feed/);
    assert.doesNotMatch(e.diagnostics[1]!.remedy!,/placement per component/);
    return true;
  });
});
