import {
  clockwise, digest, mmToNm, objectId, type Diagnostic, type ObjectId, type Origin, type Point,
} from "../contracts/index.ts";
import { optional, value, type Form } from "./sexpr.ts";

export async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return digest(Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, "0")).join(""));
}
export const encode = (s: string) => new TextEncoder().encode(s);

export function point<F extends Point<"board" | "sheet" | "local">["frame"]>(frame: F, form: Form): Point<F> {
  return { frame, x: mmToNm(value(form)), y: mmToNm(value(form, 1)) };
}
export function orientation(at: Form) {
  // KiCad stores positive rotation counterclockwise. Same decimal scale as mm.
  if (at.items.length > 3) throw Error("Invalid placement");
  return clockwise(at.items.length === 3 ? -mmToNm(value(at, 2)) : 0);
}
export function uuid(node: Form) {
  const raw = optional(node, "uuid") ?? optional(node, "tstamp");
  if (raw === undefined) return null;
  return normalizeUuid(raw);
}
export function normalizeUuid(raw: string) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw)) throw Error("Malformed UUID");
  return raw.toLowerCase();
}
export function requireUuid(node: Form) {
  const id = uuid(node);
  if (!id) throw Error("Missing UUID in " + node.tag);
  return id;
}
export type SourceForm = Readonly<{ root: Form; origin: Origin }>;
export type Identity = Readonly<{ id: ObjectId | null; uuid: string | null; origin: Origin }>;

export function context(doc: SourceForm, scope: string, diagnostics: Diagnostic[]) {
  const seen = new Set<string>();
  const rootId = uuid(doc.root);
  if (rootId) seen.add(rootId);
  function warn(node: Form, code: string, message: string) {
    diagnostics.push({ severity: "warning", code: "kicad." + code, message,
      origin: { ...doc.origin, span: node.span } });
  }
  function identity(node: Form): Identity {
    const key = uuid(node);
    if (key && seen.has(key)) throw Error("Duplicate UUID in instance");
    if (key) seen.add(key);
    else warn(node, "identity", "No UUID. Clear selection when this resource reloads.");
    return { uuid: key, id: key ? objectId(node.tag + ":" + scope + ":" + key) : null,
      origin: { ...doc.origin, span: node.span } };
  }
  return { identity, warn };
}
