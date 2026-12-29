import { mmToNm, nm, type Nm } from "../contracts/index.ts";
import { byId, check, fields, id, list, lookup, match, member, scope, unique } from "./check.ts";

export type Vector = readonly [Nm, Nm, Nm];
export type Transform = { origin: Vector; translation: Vector; rotation: number[][] };
export type Port = { id: string; pin: string; board: string };
export type Link = { id: string; from: string; to: string };
export type Assembly = {
  instances: { id: string; design: string; transform: Transform | null }[];
  pairs: { from: string; to: string }[];
};

export function vector(input: unknown, author: boolean): Vector {
  const [x, y, z] = list(input, 3, v => author ? mmToNm(v as string) : nm(v as number), 3);
  return [x!, y!, z!];
}

function transform(input: unknown, author: boolean): Transform {
  const t = fields(input, "origin translation", "rotation");
  const rotation = list(t.rotation === undefined ? [[1,0,0],[0,1,0],[0,0,1]] : t.rotation, 3,
    row => list(row, 3, n => {
      check(n === 1 || n === -1 || n === 0, "Invalid rotation entry");
      return n;
    }, 3), 3);
  const [a,b,c] = rotation as [number[], number[], number[]];
  check(rotation.every(row => row.filter(Boolean).length === 1) &&
    a[0]! * (b[1]!*c[2]! - b[2]!*c[1]!) + a[1]! * (b[2]!*c[0]! - b[0]!*c[2]!) +
    a[2]! * (b[0]!*c[1]! - b[1]!*c[0]!) === 1, "Expected proper signed permutation");
  return { origin: vector(t.origin, author), translation: vector(t.translation, author), rotation };
}

export function worldPoint(t: Transform, local: Vector): Vector {
  const delta = local.map((n, i) => BigInt(nm(n)) - BigInt(t.origin[i]!));
  const axis = (i: number) => nm(Number(t.rotation[i]!.reduce(
    (sum, sign, j) => sum + BigInt(sign) * delta[j]!, BigInt(t.translation[i]!))));
  return [axis(0), axis(1), axis(2)];
}

export function readLink(input: unknown): Link {
  const l = fields(input, "id from to");
  return { id: id(l.id), from: member(l.from), to: member(l.to) };
}

export function readAssembly(input: unknown, author: boolean): Assembly {
  const data = fields(input, author ? "version instances pairs" : "instances pairs");
  check(!author || data.version === 1, "Unsupported assembly version");
  const instances = list(data.instances, 64, v => {
    const row = fields(v, "id design", "transform");
    return { id: scope(row.id), design: scope(row.design),
      transform: row.transform === (author ? undefined : null) ? null : transform(row.transform, author) };
  }, 1).sort(byId);
  unique(instances.map(i => i.id), "assembly occurrence");
  const endpoint = (v: unknown) => match(v, /^[a-z][a-z0-9-]{0,19}:[a-z][a-z0-9-]{0,19}:[a-z][a-z0-9-]{0,31}$/);
  const pairs = list(data.pairs, 256, v => {
    const pair = fields(v, "from to");
    return { from: endpoint(pair.from), to: endpoint(pair.to) };
  });
  unique(pairs.map(p => [p.from,p.to].sort().join(" ")), "assembly pair");
  return { instances, pairs };
}

// A pair identifies two actual occurrences. Evaluate it against the intended
// port graph without ever adding an edge to either design's copper graph.
export function compareLinks(ports: Port[], links: Link[], assembly: Assembly | null) {
  unique(ports.map(p => p.id), "port");
  unique(ports.map(p => p.pin), "port terminal");
  unique(links.map(l => l.id), "link");
  unique(links.flatMap(l => [l.from,l.to]), "intended port endpoint");
  const boundary = new Set(links.flatMap(l => lookup(ports,l.from).board !== lookup(ports,l.to).board
    ? [l.from,l.to] : []));
  const actual = new Map<string,string[]>();
  const instances = assembly?.instances ?? [];
  function port(key: string) {
    const occurrence = lookup(instances, key.split(":")[0]!);
    const p = lookup(ports, key.slice(occurrence.id.length + 1));
    check(p.board === occurrence.design, "Port on wrong board occurrence");
    return p;
  }
  for (const { from, to } of assembly?.pairs ?? []) {
    check(port(from).board !== port(to).board, "Unsupported same-design assembly pair");
    for (const [a,b] of [[from,to],[to,from]] as const) {
      check(boundary.has(port(a).id), "Unexpected assembly port");
      const targets = actual.get(a) ?? [];
      targets.push(b);
      actual.set(a, targets);
    }
  }
  return links.map(link => {
    const a = lookup(ports, link.from), b = lookup(ports, link.to);
    if (a.board === b.board) return { ...link, state: "local" as const };
    let missing = false, crossed = false, ambiguous = false;
    for (const [source,target] of [[a,b],[b,a]] as const) {
      const copies = instances.filter(i => i.design === source.board);
      if (!copies.length) missing = true;
      for (const copy of copies) {
        const peers = actual.get(copy.id + ":" + source.id) ?? [];
        if (!peers.length) missing = true;
        if (peers.length > 1) ambiguous = true;
        if (peers.some(key => port(key).id !== target.id)) crossed = true;
      }
    }
    const state = ambiguous ? "ambiguous" : crossed ? "crossed" : missing ? "missing" : "paired";
    return { ...link, state };
  });
}
