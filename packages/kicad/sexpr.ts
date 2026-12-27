// Spans index original bytes. No pretty printing, key sorting or re-encoding of
// untouched subtrees, including syntax that the projections do not interpret.
export type Span = readonly [number, number];
export type Atom = Readonly<{ value: string; quoted: boolean; span: Span }>;
export type Form = Readonly<{ tag: string; items: readonly (Form | Atom)[]; span: Span }>;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function parse(bytes: Uint8Array): Form {
  let i = 0;
  let count = 0;
  if (bytes.length > 64 * 1024 * 1024 || bytes.includes(0)) throw Error("Invalid document size or NUL");
  utf8.decode(bytes); // also validate comments
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) i = 3;
  const space = () => [9, 10, 13, 32].includes(bytes[i]!);
  function skip() {
    while (i < bytes.length) {
      if (space()) i++;
      else if (bytes[i] === 35) {
        while (i < bytes.length && bytes[i] !== 10) i++;
      } else break;
    }
  }
  function atom(): Atom {
    const start = i;
    const quoted = bytes[i] === 34;
    if (quoted) {
      i++;
      while (i < bytes.length && bytes[i] !== 34) {
        if (bytes[i] === 92) i++;
        i++;
      }
      if (bytes[i++] !== 34) throw Error("Unterminated string");
    } else {
      while (i < bytes.length && !space() && ![34, 40, 41].includes(bytes[i]!)) i++;
      if (i === start) throw Error("Expected atom");
    }
    const raw = utf8.decode(bytes.subarray(start, i));
    const value = quoted ? raw.slice(1, -1).replace(/\\(["\\nrt])/g,
      (_, c: string) => c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c) : raw;
    return { value, quoted, span: [start, i] };
  }
  function form(depth: number): Form {
    const start = i;
    if (depth > 128 || bytes[i++] !== 40) throw Error("Invalid list or nesting limit");
    skip();
    const head = atom();
    if (head.quoted) throw Error("Expected list keyword");
    const items: (Atom | Form)[] = [];
    skip();
    while (bytes[i] !== 41) {
      if (i >= bytes.length || ++count > 2_000_000) throw Error("Incomplete or oversized expression");
      items.push(bytes[i] === 40 ? form(depth + 1) : atom());
      skip();
    }
    return { tag: head.value, items, span: [start, ++i] };
  }
  skip();
  const root = form(0);
  skip();
  if (i !== bytes.length) throw Error("Trailing input");
  return root;
}

export function children(node: Form, tag?: string) {
  return node.items.filter((item): item is Form => "tag" in item && (!tag || tag === item.tag));
}
export function one(node: Form, tag: string) {
  const matches = children(node, tag);
  if (matches.length > 1) throw Error("Duplicate " + tag);
  return matches[0];
}
export function need(node: Form, tag: string) {
  const child = one(node, tag);
  if (!child) throw Error("Missing " + tag);
  return child;
}
export function atomAt(node: Form, position = 0) {
  const item = node.items[position];
  if (!item || !("value" in item)) throw Error("Missing atom in " + node.tag);
  return item;
}
export const value = (node: Form, position = 0) => atomAt(node, position).value;
export const field = (node: Form, tag: string) => value(need(node, tag));
export function optional(node: Form, tag: string) {
  const item = one(node, tag);
  return item && value(item);
}
export function property(node: Form, name: string) {
  const matches = children(node, "property").filter(item => value(item) === name);
  if (matches.length > 1) throw Error("Duplicate property");
  return matches[0] && atomAt(matches[0], 1);
}

export function checkVersions(root: Form) {
  const allowed = new Map([
    ["kicad_pcb", ["20240108", "20241229", "20260206"]],
    ["footprint", ["20240108", "20241229", "20260206"]],
    ["kicad_sch", ["20231120", "20250114", "20260306"]],
    ["kicad_symbol_lib", ["20231120", "20241209", "20251024"]],
    ["sym_lib_table", ["7"]], ["fp_lib_table", ["7"]],
  ]);
  const version = one(root, "version") && field(root, "version");
  if (!version || !allowed.get(root.tag)?.includes(version)) throw Error("Unsupported KiCad document or version");
  return version;
}

// Pure preview only. Reparse and locate the property in these exact bytes,
// never splice offsets supplied by a caller or overwrite the source.
export function previewValue(bytes: Uint8Array, uuid: string, next: string): Uint8Array {
  const root = parse(bytes);
  checkVersions(root);
  const tag = root.tag === "kicad_sch" ? "symbol" : root.tag === "kicad_pcb" ? "footprint" : null;
  if (!tag || /\p{Surrogate}/u.test(next) || /[\x00-\x1f]/.test(next)) throw Error("Invalid preview");
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(uuid)) throw Error("Malformed UUID");
  const matches = children(root, tag).filter(node => optional(node, "uuid")?.toLowerCase() === uuid.toLowerCase());
  const item = matches.length === 1 && property(matches[0]!, "Value");
  if (!item || !item.quoted) throw Error("Missing or ambiguous target");
  const [start, end] = item.span;
  const replacement = new TextEncoder().encode(JSON.stringify(next));
  const output = new Uint8Array(bytes.length + replacement.length - (end - start));
  output.set(bytes.subarray(0, start));
  output.set(replacement, start);
  output.set(bytes.subarray(end), start + replacement.length);
  parse(output);
  return output;
}
