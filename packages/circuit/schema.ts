import { netName } from "../contracts/index.ts";

// A closed subset of JSON Schema 2020-12. The runtime reader and TypeScript
// model use these same rules. Cross-reference checks live in index.ts.
type Rule =
  | { oneOf: readonly [Rule, Rule] }
  | { type: "string"; pattern: string; description: string }
  | { type: "string"; enum: readonly string[] }
  | { type: "integer"; minimum: number; maximum: number }
  | { type: "array"; items: Rule; minItems: number; maxItems: number }
  | { type: "object"; properties: Record<string, Rule>; required: readonly string[]; additionalProperties: false };

type Model<R> =
  R extends { oneOf: readonly (infer U)[] } ? Model<U> :
  R extends { properties: infer P } ? { readonly [K in keyof P]: Model<P[K]> } :
  R extends { items: infer I } ? readonly Model<I>[] :
  R extends { enum: readonly (infer V)[] } ? V :
  R extends { type: "integer" } ? number : string;

const record = <const P extends Record<string, Rule>>(properties: P) => ({
  type: "object", properties, required: Object.keys(properties) as readonly string[], additionalProperties: false,
} as const);
const list = <const T extends Rule>(items: T, minItems: number, maxItems: number) =>
  ({ type: "array", items, minItems, maxItems } as const);
const field = (pattern: RegExp, description: string) =>
  ({ type: "string", pattern: pattern.source, description } as const);
const id = field(/^[a-z][a-z0-9-]{0,31}$/, "Use a stable lowercase ID of up to 32 letters, digits or hyphens starting with a letter.");
const number = { type: "string", enum: ["1", "2"] } as const;
const terminal = record({ component: id, pin: id });

export const circuitSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  ...record({
    version: { type: "string", enum: ["1"] },
    project: id,
    symbols: list(record({
      id, kind: { type: "string", enum: ["resistor", "capacitor", "testpoint"] },
      pins: list(record({ id, number, type: { type: "string", enum: ["passive"] } }), 1, 2),
    }), 1, 32),
    footprints: list(record({
      id,
      libraryId: field(/^[A-Za-z][A-Za-z0-9_-]{0,47}:[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/, "Use Library:Footprint without paths or variables."),
      pads: list(number, 1, 2),
    }), 1, 32),
    components: list(record({
      id, symbol: id, footprint: id,
      ref: field(/^(R|C|TP)[1-9][0-9]{0,4}$/, "Use a numbered R, C or TP reference without leading zeros."),
      value: field(/^[A-Za-z0-9][A-Za-z0-9_+.%/-]{0,15}$/, "Use a short plain value such as 4.7k or 100nF (up to 16 characters)."),
    }), 1, 32),
    nets: list(record({
      id, name: field(netName, "Use up to ten characters, including an optional leading + or -. Start the rest with an uppercase letter or digit, then use uppercase letters, digits or underscores, as in +12V."),
      terminals: list(terminal, 2, 64),
    }), 1, 32),
    constraints: list(record({
      id, net: id, maxPins: { type: "integer", minimum: 2, maximum: 64 },
    }), 0, 32),
  }),
} as const;

// Only project authoring opts into v2. Its two closed net shapes are
// disjoint by presence of status, including when the marker is malformed.
const complete = circuitSchema.properties.nets.items;
const unresolved = record({
  ...complete.properties, status: { type: "string", enum: ["unresolved"] },
  terminals: list(terminal, 1, 1),
});
export const circuitSchemaV2 = {
  $schema: circuitSchema.$schema,
  ...record({
    ...circuitSchema.properties, version: { type: "string", enum: ["2"] },
    nets: list({ oneOf: [complete, unresolved] }, 1, 32),
  }),
} as const;

// Consumers and the validator share this schema, including nested rule arrays.
function freezeSchema(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeSchema(child);
}
freezeSchema(circuitSchema);
freezeSchema(circuitSchemaV2);

export type CircuitV2 = Model<typeof circuitSchemaV2>;

export type Circuit = Model<typeof circuitSchema>;
export type Component = Circuit["components"][number];
export type SymbolDefinition = Circuit["symbols"][number];
export type Net = Circuit["nets"][number];
export type Footprint = Circuit["footprints"][number];

export class InvalidCircuit extends Error {
  readonly code: string;
  readonly remedy: string;

  constructor(code: string, path: string, reason: string, remedy: string) {
    super(`${path} — ${reason}`);
    this.code = "circuit." + code;
    this.remedy = remedy;
  }
}

function check(rule: Rule, value: unknown, path: string): void {
  if ("oneOf" in rule) {
    const marked = value !== null && typeof value === "object" && Object.hasOwn(value, "status");
    return check(rule.oneOf[marked ? 1 : 0], value, path);
  }
  const invalid = (remedy: string) => new InvalidCircuit("shape", path, "Invalid " + rule.type, remedy);
  switch (rule.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Provide an object.");
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(rule.properties, key)) {
          throw new InvalidCircuit("unsupported", path, "Unknown field " + JSON.stringify(key).slice(0, 80),
            "Use only " + rule.required.join(", ") + ".");
        }
      }
      for (const key of rule.required) {
        if (!Object.hasOwn(value, key)) throw new InvalidCircuit("missing", path, "Missing " + key, "Supply " + key + ".");
        check(rule.properties[key]!, (value as Record<string, unknown>)[key], path + "." + key);
      }
      return;
    }
    case "array":
      if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems) {
        throw invalid(`Provide ${rule.minItems} to ${rule.maxItems} entries.`);
      }
      value.forEach((item, i) => check(rule.items, item, path + "[" + i + "]"));
      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value) || value < rule.minimum || value > rule.maximum) {
        throw invalid(`Provide an integer from ${rule.minimum} to ${rule.maximum}.`);
      }
      return;
    case "string":
      if ("enum" in rule) {
        if (typeof value !== "string" || !rule.enum.includes(value)) {
          throw new InvalidCircuit(path === "$.version" ? "version" : "unsupported", path,
            "Unsupported value", "Choose " + rule.enum.join(" or ") + ".");
        }
      } else if (typeof value !== "string" || !new RegExp(rule.pattern).test(value)) {
        throw invalid(rule.description);
      }
  }
}

export function decode(bytes: Uint8Array): Circuit;
export function decode(bytes: Uint8Array, allowV2: boolean): Circuit | CircuitV2;
export function decode(bytes: Uint8Array, allowV2 = false): Circuit | CircuitV2 {
  let text: string;
  let parsed: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    throw new InvalidCircuit("json", "$", "Invalid UTF-8 or JSON syntax", "Check encoding, quotes, separators and closing brackets.");
  }

  // JSON.parse validates grammar but silently overwrites duplicate members
  // and rounds decimals. Inspect original tokens, including escaped keys.
  const objects: Set<string>[] = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]|-?[0-9][0-9.eE+-]*/g)) {
    const token = match[0];
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.startsWith('"')) {
      if (!/^\s*:/.test(text.slice(match.index + token.length))) continue;
      const key = JSON.parse(token);
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw new InvalidCircuit("duplicate-key", "Offset " + match.index,
        "Duplicate JSON key " + token.slice(0, 80), "Keep exactly one definition of this field.");
      keys.add(key);
    } else if (!/^[0-9]{1,2}$/.test(token)) {
      throw new InvalidCircuit("number", "Offset " + match.index, "Unsupported numeric spelling",
        "Only maxPins takes a number. Use a plain integer from 2 to 64.");
    }
  }
  if (parsed && typeof parsed === "object" && "version" in parsed) {
    if (allowV2 && parsed.version === "2") {
      check(circuitSchemaV2, parsed, "$");
      return parsed as CircuitV2;
    }
    check(circuitSchema.properties.version, parsed.version, "$.version");
  }
  check(circuitSchema, parsed, "$");
  return parsed as Circuit;
}
