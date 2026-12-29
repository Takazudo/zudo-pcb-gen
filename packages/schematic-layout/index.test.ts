import assert from "node:assert/strict";
import test from "node:test";
import { objectId } from "../contracts/index.ts";
import { imported, pairBoard, type CircuitSheet } from "./source.ts";
import { layout, bundles, circuitPages } from "./index.ts";
import { compile, exported, sequencer, backplane } from "./examples.ts";

// Reconstruct the painted terminal sets from coordinates alone, without
// reading the rows' net assignments or consulting the board pairing code.
function connections(sheet:CircuitSheet, only?:string) {
  const {placements,wires,width,height} = layout(sheet, only ? objectId(only) : undefined);
  const contacts = new Map<number,string>();
  for (const {part,rows,top,height:h} of placements) {
    assert.ok(top>=0 && top+h<=height);
    for (const {pin,y} of rows) {
      assert.ok(!contacts.has(y) && y>top && y<top+h);
      contacts.set(y,part.ref+"."+pin.number);
    }
  }
  return wires.map(({signal,x,taps,from,to},i) => {
    assert.ok(x>178 && x<width);
    assert.ok(wires.slice(0,i).every(w => x!==w.x || to<w.from || w.to<from));
    return signal.name+" "+taps.map(({y}) => {
      assert.ok(y>=from && y<=to && contacts.has(y));
      return contacts.get(y);
    }).sort().join(" ");
  }).sort();
}

test("generated circuits preserve every terminal through reordering and isolation", async () => {
  for (const name of ["parallel","divider"] as const) {
    const {sheet,board} = await compile(name);
    const expected = name === "parallel" ? ["RETURN C4.2 R8.1","SIGNAL C4.1 R8.2"] :
      ["GND R2.2 TP2.1","IN R1.1 TP1.1","OUT R1.2 R2.1 TP3.1"];
    const source = structuredClone(sheet);
    assert.deepEqual(connections(sheet),expected);
    assert.deepEqual(connections({parts:sheet.parts.toReversed(),nets:sheet.nets.toReversed()}),expected);
    const pair = pairBoard(sheet,board,"local");
    for (const net of sheet.nets) {
      assert.deepEqual(connections(sheet,net.id),expected.filter(row => row.startsWith(net.name+" ")));
    }
    for (const part of sheet.parts) for (const pin of part.pins) {
      const [pad] = pair.onBoard(pin);
      assert.ok(pad);
      assert.equal(pair.onSheet(pad),pin);
      assert.equal(pad.pin,pin.number);
      assert.equal(board.footprints.find(fp => fp.pads.includes(pad))!.ref,part.ref);
    }
    assert.deepEqual(sheet,source);
  }
});

test("imported indexed lines stay independent and duplicate physical lands map to one pin", async () => {
  const {sheet,board,project} = await sequencer();
  // Independent check of this fixture's unrotated header geometry. Pin 1
  // starts at +4 mm X, with each successive contact another 4 mm down.
  const input = project.sheets[0]!;
  const geometry = input.symbols.flatMap(symbol => symbol.pins.map(pin => {
    const end = input.wires.find(w => w.points[0]!.x === symbol.at.x+4_000_000 &&
      w.points[0]!.y === symbol.at.y+(Number(pin.number)-1)*4_000_000)!.points[1]!;
    const name = input.labels.find(l => l.at.x === end.x && l.at.y === end.y)!.text;
    return [symbol.reference,pin.number,name];
  }));
  assert.deepEqual(geometry,sheet.parts.flatMap(p => p.pins.map(t =>
    [p.ref,t.number,sheet.nets.find(n => n.id===t.net)!.name])));
  assert.deepEqual(connections(sheet),["CLOCK J5.3 J6.1","GND J5.4 J6.4","STEP[0] J5.1 J6.2","STEP[1] J5.2 J6.3"]);
  assert.equal(layout(sheet).buses.length,1);
  const pair = pairBoard(sheet,board,"exact");
  const grounds = board.footprints[1]!.pads.slice(3);
  const pin = sheet.parts[1]!.pins[3]!;
  assert.deepEqual(pair.onBoard(pin),grounds);
  for (const pad of grounds) assert.equal(pair.onSheet(pad),pin);
  assert.deepEqual(pair.onBoard({...pin}),[]);
  assert.equal(pair.onSheet({...grounds[0]!}),undefined);
  const stale = structuredClone(board);
  stale.footprints[0]!.pads[0]!.net = "STEP[1]";
  assert.throws(() => pairBoard(sheet,stale,"exact"),/mismatch/);
});

test("unresolved and ambiguous netlist entries cannot silently change meaning", async () => {
  const {project,sheet} = await sequencer();
  for (const text of [exported.replace("STEP[1]","STEP[0]"),exported.replace("pin 2","pin 9"),
    exported.replace("Expander","Changed"),exported.replace("(nets","(nets (net (name orphan))")])
    assert.throws(() => imported(project,Buffer.from(text)));
  assert.throws(() => layout({...sheet,parts:[...sheet.parts,sheet.parts[0]!]}),/Duplicate/);
  assert.throws(() => layout(sheet,objectId("gone")),/Unknown/);
  assert.deepEqual(connections({parts:[],nets:[]}),[]);
});

test("sparse buses retain identifiers, indices and duplicate display names", () => {
  const signals = ["S[10]","S[2]","S[2]","A[1]"].map((name,i) => ({id:objectId("s"+i),name}));
  assert.deepEqual(bundles(signals).map(g => [g.bus,...g.members.map(n => n.id)]),
    [["S","s1","s2","s0"],[null,"s3"]]);
});

test("large imported sheets preserve every electrical assignment across page boundaries", async () => {
  const {sheet} = await backplane();
  const before = structuredClone(sheet);
  const pages = circuitPages(sheet);
  assert.equal(pages.length,64);
  const actual = pages.flatMap(page => {
    assert.ok(layout(page).height<600 && layout(page).width<=560);
    return connections(page);
  });
  const expected = Array.from({length:64},(_,j) => Array.from({length:8},(_,i)=>
    "LINK["+(i+1)+"] J"+(j+1)+"."+(i+1))).flat();
  assert.deepEqual(actual.sort(),expected.sort());
  const solo = circuitPages(sheet,sheet.nets[2]!.id);
  assert.equal(solo.length,64);
  assert.deepEqual(solo.flatMap(page => connections(page,sheet.nets[2]!.id)).sort(),
    expected.filter(row=>row.startsWith("LINK[3]")));
  assert.deepEqual(sheet,before);
});

test("a large symbol retains its pin identities when split, including isolated later pages", async () => {
  const {sheet} = await backplane();
  const pins = sheet.parts.slice(0,3).flatMap(part=>part.pins)
    .map((pin,i)=>({...pin,number:String(i+1),net:sheet.nets[i<16?0:1]!.id}));
  const input = {parts:[{...sheet.parts[0]!,pins}],nets:sheet.nets.slice(0,2)};
  const pages = circuitPages(input);
  assert.deepEqual(pages.flatMap(p=>p.parts.flatMap(part=>part.pins)),pins);
  const isolated = circuitPages(input,input.nets[1]!.id);
  assert.equal(isolated.length,1);
  assert.deepEqual(isolated[0]!.parts[0]!.pins,pins.slice(16));
});

test("interleaved islands with identical bus labels stay separate across reflow", async () => {
  const {sheet} = await sequencer();
  // Two independent headers per channel. Only IDs distinguish the two sets
  // of CLOCK, GND and STEP signals. Deliberately interleave source symbols.
  const copy = (id:string) => objectId("copy-"+id);
  const second = sheet.parts.map(p=>({
    ...p,id:copy(p.id),ref:p.ref+"B",
    pins:p.pins.map(pin=>({...pin,id:copy(pin.id),net:copy(pin.net)})),
  }));
  const mixed = {
    parts:sheet.parts.flatMap((p,i)=>[p,second[i]!]),
    nets:[...sheet.nets,...sheet.nets.map(n=>({...n,id:copy(n.id)}))],
  };
  const before = structuredClone(mixed);
  for (const parts of [mixed.parts,mixed.parts.toReversed()]) {
    const input = {...mixed,parts};
    const groups = [["J5","J6"],["J5B","J6B"]];
    const plan = layout(input);
    const refs = plan.placements.map(p=>p.part.ref);
    assert.deepEqual([refs.slice(0,2).sort(),refs.slice(2).sort()].sort(),groups);
    const pages = circuitPages(input);
    assert.deepEqual(pages.map(p=>p.parts.map(s=>s.ref).sort()).sort(),groups);
    for (const page of pages) {
      assert.equal(layout(page).buses.length,1);
      const suffix = page.parts[0]!.ref.endsWith("B") ? "B" : "";
      assert.deepEqual(connections(page),[
        "CLOCK J5@.3 J6@.1","GND J5@.4 J6@.4","STEP[0] J5@.1 J6@.2","STEP[1] J5@.2 J6@.3",
      ].map(row=>row.replaceAll("@",suffix)));
    }
    for (const net of input.nets) {
      const solo = circuitPages(input,net.id);
      assert.equal(solo.length,1);
      assert.deepEqual(solo[0]!.parts.map(p=>p.ref).sort(),groups[net.id.startsWith("copy-")?1:0]);
    }
  }
  assert.deepEqual(mixed,before);
});
