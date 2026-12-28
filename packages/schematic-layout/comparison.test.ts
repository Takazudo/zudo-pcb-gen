import assert from "node:assert/strict";
import test from "node:test";
import { digest, projectId, request } from "../contracts/index.ts";
import { compareParts, pairBoard } from "./source.ts";
import { compile, sequencer } from "./examples.ts";

const revision = {...request(projectId("divider"),1,1),manifest:digest("a".repeat(64))};

test("same terminals do not establish component correspondence", async () => {
  const {sheet,board} = await compile("divider");
  const edited = {...sheet,parts:sheet.parts.map(p=>p.ref==="R1"?{...p,value:"33k"}:p)};
  const changed = structuredClone(board);
  const r1 = changed.footprints.find(fp=>fp.ref==="R1")!;
  r1.value="33k";
  const check = (s=sheet,b=board) => {
    pairBoard(s,b,"local");
    return compareParts({sheet:s,revision},{board:b,revision});
  };
  assert.equal(check().state,"Matched");
  assert.deepEqual(check(sheet,changed).conflicts,["R1 value · schematic 10k · PCB 33k"]);
  assert.deepEqual(check(edited,board).conflicts,["R1 value · schematic 33k · PCB 10k"]);
  assert.equal(check(edited,changed).state,"Matched");
  r1.library="Other:Part";
  assert.deepEqual(check(edited,changed).conflicts,["R1 footprint · schematic ZudoSynthetic:R_Wide · PCB Other:Part"]);
  r1.value=undefined;
  assert.deepEqual(check(edited,changed).unknown,["R1 value unknown"]);
  const partial = await sequencer();
  assert.equal(compareParts({sheet:partial.sheet,revision},{board:partial.board,revision}).state,"Unknown");
});

test("reject ambiguous inventories, unassigned extra terminals and mixed revisions", async () => {
  const {sheet,board} = await compile("divider");
  for (const diff of [{sequence:2},{epoch:2},{project:projectId("other")},{manifest:digest("b".repeat(64))}])
    assert.throws(()=>compareParts({sheet,revision},{board,revision:{...revision,...diff}}),/revisions/);
  const duplicate = {...sheet,parts:[...sheet.parts,sheet.parts[0]!]};
  assert.throws(()=>compareParts({sheet:duplicate,revision},{board,revision}),/Ambiguous/);
  assert.throws(()=>pairBoard(duplicate,board,"local"),/Duplicate/);
  const fp=board.footprints[0]!;
  assert.throws(()=>compareParts({sheet,revision},{board:{...board,footprints:[...board.footprints,fp]},revision}),/Ambiguous/);
  fp.pads.push({...fp.pads[0]!,pin:"99",net:""});
  assert.throws(()=>pairBoard(sheet,board,"local"),/Extra/);
});
