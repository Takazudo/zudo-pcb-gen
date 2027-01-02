export * from "./units.ts";

declare const kind: unique symbol;
type Key<K extends string> = string & { readonly [kind]: K };
export type ObjectId = Key<"object">;
export type ProjectId = Key<"project">;
export type SourceId = Key<"source">;
export type Digest = Key<"sha256">;

function key<K extends string>(s: string): Key<K> {
  if (typeof s !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(s)) {
    throw new TypeError("Invalid opaque identifier");
  }
  return s as Key<K>;
}

export const projectId = (s: string) => key<"project">(s);
export const objectId = (s: string) => key<"object">(s);
export const sourceId = (s: string) => key<"source">(s);
export function digest(s: string): Digest {
  if (typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) throw new TypeError("Invalid SHA-256");
  return s as Digest;
}

export function indexObjects<T extends { readonly id: ObjectId }>(objects: readonly T[]): ReadonlyMap<ObjectId, T> {
  const result = new Map<ObjectId, T>();
  for (const obj of objects) {
    const id = objectId(obj.id);
    if (result.has(id)) throw new Error("Duplicate object ID");
    result.set(id, obj);
  }
  return result;
}

// An epoch is minted on every open, including a reopen of the same project.
// Sequence advances at invalidation time, before async reads or parsing.
export type Request = Readonly<{ project: ProjectId; epoch: number; sequence: number }>;
export type Revision = Request & Readonly<{ manifest: Digest }>;

export function request(project: ProjectId, epoch: number, sequence: number): Request {
  if (![epoch, sequence].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new RangeError("Invalid revision counter");
  }
  return Object.freeze({ project: projectId(project), epoch, sequence });
}

export function isCurrent(active: Request, result: Request): boolean {
  return active.project === result.project && active.epoch === result.epoch &&
    active.sequence === result.sequence;
}

export function sameRevision(a: Revision, b: Revision): boolean {
  return isCurrent(a, b) && a.manifest === b.manifest;
}

export type Origin = Readonly<{
  source: SourceId;
  hash: Digest;
  format: string;
  formatVersion: string;
  // UTF-8 byte offsets [start, end) in the exact input, when known.
  span?: readonly [start: number, end: number];
}>;

export type Diagnostic = Readonly<{
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  origin?: Origin;
  object?: ObjectId;
  remedy?: string;
}>;

export type Snapshot<T> = Readonly<{
  contractVersion: 1;
  revision: Revision;
  origins: readonly Origin[];
  data: T;
}>;

export type Result<T> =
  | { readonly ok: true; readonly snapshot: Snapshot<T>; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly request: Request; readonly diagnostics: readonly [Diagnostic, ...Diagnostic[]] };

// Logical identifiers only. Filesystem capabilities remain in the host.
export type Generated = Readonly<{
  input: Revision;
  producer: string;
  version: string;
  optionsHash: Digest;
  outputHash: Digest;
  mediaType: string;
}>;

export interface SnapshotReader<T> {
  read(ticket: Request, signal: AbortSignal): Promise<Result<T>>;
}

// Deterministic input inventory. One origin per logical resource, before
// attaching per-object spans. Hashes cover raw bytes, including line endings.
export async function revision(ticket: Request, origins: readonly Origin[]): Promise<Revision> {
  const current = request(ticket.project, ticket.epoch, ticket.sequence);
  const seen = new Set<SourceId>();
  const inputs = origins.map(({ source, hash, format, formatVersion }) => {
    if (seen.has(sourceId(source))) throw new Error("Duplicate resource");
    seen.add(source);
    return [source, digest(hash), key(format), key(formatVersion)] as const;
  });
  inputs.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const bytes = new TextEncoder().encode(JSON.stringify([1, inputs]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
  return Object.freeze({ ...current, manifest: digest(hex) });
}

// Display name of a net, at most ten characters with an optional sign. Every
// accepted character is literal in a quoted KiCad label, so native files carry
// the author's spelling. Identity always comes from the net ID.
export const netName = /^(?:[A-Z0-9][A-Z0-9_]{0,9}|[+-][A-Z0-9][A-Z0-9_]{0,8})$/;
