import type { Diagnostic, Origin, Result } from "../contracts/index.ts";

type Failures = readonly [Diagnostic, ...Diagnostic[]];

export class ProjectError extends Error {
  readonly diagnostic: Diagnostic;
  readonly diagnostics: Failures;
  constructor(input: string | Failures, origin?: Origin, code = "project.invalid") {
    const rows: Failures = typeof input === "string" ? [{
      code, severity: "error", message: code === "project.invalid" && !input.startsWith("$") ? "$ — " + input : input,
    }] : input;
    const attach = (d: Diagnostic) => origin && !d.origin ? { ...d, origin } : d;
    const diagnostics: Failures = [attach(rows[0]), ...rows.slice(1).map(attach)];
    const message = diagnostics.map(d => [d.message, d.remedy].filter(Boolean).join(" ")).join("\n");
    super(message);
    this.diagnostics = diagnostics;
    // Single-diagnostic clients still see every finding and hint.
    this.diagnostic = { ...diagnostics[0], message };
  }
}

export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ProjectError(reason);
}

export async function at<T>(origin: Origin, work: () => T | Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof ProjectError) throw new ProjectError(error.diagnostics, origin);
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
    throw new ProjectError(error instanceof Error ? error.message : "Invalid resource", origin, code);
  }
}

export function accept<T>(result: Result<T>, source?: Origin) {
  if (result.ok) return result.snapshot;
  // A generated circuit is an intermediate input. Attribute projection
  // failures to the author's resource, not the temporary circuit bytes.
  if (source) {
    const [first, ...rest] = result.diagnostics;
    throw new ProjectError([{ ...first, origin: source }, ...rest.map(d => ({ ...d, origin: source }))]);
  }
  throw new ProjectError(result.diagnostics);
}

export const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

// Check duplicate keys (including escaped spellings) and numbers before using
// the parsed values. Author coordinates are decimal strings. Views use nm.
export function parse(input: Uint8Array | string, format?: "board-layout"): unknown {
  let text: string, data: unknown;
  try {
    text = typeof input === "string" ? input : new TextDecoder("utf8", { fatal: true }).decode(input);
    data = JSON.parse(text);
  } catch { throw new ProjectError("Invalid UTF-8 or JSON syntax"); }
  const stack: { path: string; keys: Set<string>; index: number; key: string }[] = [];
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]|true|false|null|-?[0-9][0-9.eE+-]*/g)) {
    const token = m[0];
    if (token === "}" || token === "]") { stack.pop(); continue; }
    const parent = stack.at(-1);
    if (token.startsWith('"') && /^\s*:/.test(text.slice(m.index + token.length))) {
      const key = JSON.parse(token) as string;
      // Keep unrecognised keys and their contents out of error output.
      const field = /^(placements|segments|vias|at|start|end|outline|clockwise|width|stackup|thickness|drill|diameter|sheets|title|version|boards|blocks|settings|models|size|instances|transform|translation|rotation|origin|notices|spacing|looseCopper|viaInPad)$/.test(key) ? "." + key : "[?]";
      check(!parent!.keys.has(key), parent!.path + field + " — Duplicate JSON key");
      parent!.keys.add(key);
      parent!.key = field;
      continue;
    }
    const path = !parent ? "$" : parent.path + (parent.index < 0 ? parent.key : "[" + parent.index++ + "]");
    if (token === "{" || token === "[") {
      check(stack.length < 24, path + " — Excessive JSON depth");
      stack.push({ path, keys: new Set(), index: token === "[" ? 0 : -1, key: "" });
    } else if (/^-?\d/.test(token) && (!/^-?\d+$/.test(token) || !Number.isSafeInteger(Number(token)))) {
      const coordinate = format === "board-layout" &&
        /^\$\.((placements|vias)\[\d+\]\.at|(segments\[\d+\]|outline)\.(start|end))\[[01]\]$/.test(path) ||
        path === "$.settings.notices.spacing";
      throw new ProjectError(path + (coordinate ? " — Expected a decimal mm string, received number " + token.slice(0,32)
        : " — Expected safe integer"));
    }
  }
  return data;
}

export function fields(value: unknown, required: string, optional = "", path = "$") {
  check(!!value && typeof value === "object" && !Array.isArray(value), path + " — Expected object");
  const keys = required.split(" ").filter(Boolean);
  const allowed = new Set([...keys, ...optional.split(" ").filter(Boolean)]);
  const missing = keys.find(k => !Object.hasOwn(value, k));
  check(!missing && Object.keys(value).every(k => allowed.has(k)),
    path + (missing ? "." + missing : "") + " — Expected " +
    [required && "fields " + required, optional && "optional " + optional].filter(Boolean).join(" and "));
  return value as Record<string, unknown>;
}

export function list<T>(value: unknown, max: number, read: (v: unknown, index: number) => T, min = 0): T[] {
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
export function title(value: unknown, path: string) {
  const rule = /^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,63}$/;
  if (typeof value === "string" && rule.test(value)) return value;
  const actual = typeof value === "string" ? JSON.stringify(value.slice(0,64)) : typeof value;
  throw new ProjectError(path + " — Expected " + rule.source + ", received " + actual);
}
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
