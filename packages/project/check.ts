import type { Diagnostic, Origin, Result } from "../contracts/index.ts";

export class ProjectError extends Error {
  readonly diagnostic: Diagnostic;
  constructor(message: string, origin?: Origin, code = "project.invalid") {
    super(message);
    this.diagnostic = { code, severity: "error", message, ...(origin && { origin }) };
  }
}

export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ProjectError(reason);
}

export async function at<T>(origin: Origin, work: () => T | Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof ProjectError && error.diagnostic.origin) throw error;
    const code = error instanceof ProjectError ? error.diagnostic.code :
      error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
    throw new ProjectError(error instanceof Error ? error.message : "Invalid resource", origin, code);
  }
}

export function accept<T>(result: Result<T>) {
  if (result.ok) return result.snapshot;
  const { message, code } = result.diagnostics[0];
  throw new ProjectError(message, undefined, code);
}

export const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

// Check duplicate keys (including escaped spellings) and numbers before using
// the parsed values. Author coordinates are decimal strings. Views use nm.
export function parse(input: Uint8Array | string): unknown {
  const text = typeof input === "string" ? input : new TextDecoder("utf8", { fatal: true }).decode(input);
  const data: unknown = JSON.parse(text);
  const stack: Set<string>[] = [];
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]|-?[0-9][0-9.eE+-]*/g)) {
    const token = m[0];
    if (token === "{" || token === "[") {
      check(stack.length < 24, "Excessive JSON depth");
      stack.push(new Set());
    } else if (token === "}" || token === "]") stack.pop();
    else if (token.startsWith('"')) {
      if (!/^\s*:/.test(text.slice(m.index + token.length))) continue;
      const key = JSON.parse(token) as string;
      const keys = stack.at(-1)!;
      check(!keys.has(key), "Duplicate JSON key");
      keys.add(key);
    } else check(/^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)), "Expected safe integer");
  }
  return data;
}

export function fields(value: unknown, required: string, optional = "") {
  check(!!value && typeof value === "object" && !Array.isArray(value), "Expected object");
  const keys = required.split(" ");
  const allowed = new Set([...keys, ...optional.split(" ").filter(Boolean)]);
  check(keys.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => allowed.has(k)),
    "Expected fields " + required + (optional ? " and optional " + optional : ""));
  return value as Record<string, unknown>;
}

export function list<T>(value: unknown, max: number, read: (v: unknown) => T, min = 0): T[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, "Invalid collection size");
  return value.map(read);
}

export function match(value: unknown, pattern: RegExp): string {
  check(typeof value === "string" && pattern.test(value), "Expected " + pattern.source);
  return value;
}

export const id = (v: unknown) => match(v, /^[a-z][a-z0-9-]{0,31}$/);
export const scope = (v: unknown) => match(v, /^[a-z][a-z0-9-]{0,19}$/);
export const ref = (v: unknown) => match(v, /^(R|C|TP)[1-9][0-9]{0,4}$/);
export const member = (v: unknown) => match(v, /^[a-z][a-z0-9-]{0,19}:[a-z][a-z0-9-]{0,31}$/);
export const title = (v: unknown) => match(v, /^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,63}$/);
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const byId = (a: { id: string }, b: { id: string }) => compare(a.id, b.id);

export function unique(values: readonly string[], what: string) {
  check(new Set(values).size === values.length, "Duplicate " + what);
}
export function lookup<T extends { id: string }>(rows: readonly T[], key: string): T {
  const row = rows.find(r => r.id === key);
  check(row, "Unknown ID " + key);
  return row;
}

export function freeze<T>(data: T): T {
  if (data && typeof data === "object" && !Object.isFrozen(data)) {
    for (const value of Object.values(data)) freeze(value);
    Object.freeze(data);
  }
  return data;
}
