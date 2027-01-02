import {
  digest, objectId, request, revision, sourceId,
  type Digest, type ObjectId, type Origin, type Request, type Result, type SourceId,
} from "../contracts/index.ts";
import { decode, InvalidCircuit, type CircuitV2, type Circuit, type SymbolDefinition } from "./schema.ts";
export { circuitSchema, circuitSchemaV2, type CircuitV2, type Circuit, type Component, type SymbolDefinition, type Net, type Footprint } from "./schema.ts";

export type Terminal = Readonly<{
  id: ObjectId;
  component: string;
  pin: string;
  number: string;
  net: string;
}>;
export type LogicalDesign = Circuit & { readonly connections: readonly Terminal[] };

export type AuthorDesign = LogicalDesign | (CircuitV2 & { readonly connections: readonly Terminal[] });

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Digest> {
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return digest(Array.from(new Uint8Array(result), n => n.toString(16).padStart(2, "0")).join(""));
}

export const prefix = { resistor: "R", capacitor: "C", testpoint: "TP" } as const;

function unique(seen: Map<string,string>, name: string, path: string) {
  if (seen.has(name)) throw new InvalidCircuit("duplicate", path, "Duplicate " + name + ", first declared at " + seen.get(name), "Give each entry a distinct identifier.");
  seen.set(name, path);
}

function resolve<T extends { id: string }>(entries: readonly T[], id: string, path: string): T {
  const entry = entries.find(row => row.id === id);
  if (!entry) throw new InvalidCircuit("reference", path, "Unknown ID " + id, "Use an ID declared in the corresponding collection.");
  return entry;
}

function numbers(symbol: SymbolDefinition) {
  return symbol.kind === "testpoint" ? "1" : "12";
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byId = (a: { id: string }, b: { id: string }) => compare(a.id, b.id);

function normalize(d: Circuit | CircuitV2): AuthorDesign {
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(d.project)) {
    throw new InvalidCircuit("filename", "$.project", "Reserved device name", "Choose a portable project ID for the output filename.");
  }
  const ids = new Map<string,string>();
  for (const key of ["symbols", "footprints", "components", "nets", "constraints"] as const) {
    d[key].forEach((row, i) => unique(ids, row.id, `$.${key}[${i}].id`));
  }

  const symbols = d.symbols.map(({ id, kind, pins }, i) => {
    const path = `$.symbols[${i}].pins`;
    const localIds = new Map<string,string>();
    const sorted = pins.map(({ id, number, type }, j) => {
      unique(localIds, id, path + "[" + j + "].id");
      return { id, number, type };
    }).sort((a, b) => Number(a.number) - Number(b.number));
    const expected = numbers(d.symbols[i]!);
    if (sorted.map(p => p.number).join("") !== expected) {
      throw new InvalidCircuit("pins", path, "Wrong pin numbers for " + kind, "Declare exactly " + [...expected].join(" and ") + ".");
    }
    return { id, kind, pins: sorted };
  });
  const libraries = new Map<string,string>();
  const footprints = d.footprints.map(({ id, libraryId, pads }, i) => {
    const path = `$.footprints[${i}]`;
    unique(libraries, libraryId.toLowerCase(), path + ".libraryId");
    const sorted = [...pads].sort();
    if (!["1", "12"].includes(sorted.join(""))) {
      throw new InvalidCircuit("pads", path + ".pads", "Invalid pad numbering", 'Use ["1"] or ["1", "2"].');
    }
    return { id, libraryId, pads: sorted };
  });
  const refs = new Map<string,string>();
  const components = d.components.map(({ id, ref, value, symbol, footprint }, i) => {
    const path = `$.components[${i}]`;
    unique(refs, ref, path + ".ref");
    const definition = resolve(symbols, symbol, path + ".symbol");
    const land = resolve(footprints, footprint, path + ".footprint");
    if (!ref.startsWith(prefix[definition.kind])) {
      throw new InvalidCircuit("prefix", path + ".ref", "Reference disagrees with symbol", "Use prefix " + prefix[definition.kind] + ".");
    }
    if (land.pads.join("") !== numbers(definition)) {
      throw new InvalidCircuit("mapping", path + ".footprint", "Pin and pad sets differ", "Map every numbered pin to exactly one matching pad.");
    }
    return { id, ref, value, symbol, footprint };
  });

  const names = new Map<string,string>();
  const connected = new Map<string, Terminal>();
  const nets = d.nets.map((net, i) => {
    const { id, name, terminals } = net;
    const path = `$.nets[${i}]`;
    unique(names, name, path + ".name");
    const endpoints = terminals.map(({ component, pin }, j) => {
      const at = path + ".terminals[" + j + "]";
      const part = resolve(components, component, at + ".component");
      const symbol = resolve(symbols, part.symbol, at);
      const { number } = resolve(symbol.pins, pin, at + ".pin");
      const key = component + ":" + pin;
      const previous = connected.get(key);
      if (previous) throw new InvalidCircuit("multiple", at, key + " already assigned to " + previous.net,
        "List each terminal exactly once across all nets.");
      connected.set(key, { id: objectId("pin:" + component + ":" + symbol.id + ":" + pin), component, pin, number, net: id });
      return { component, pin };
    }).sort((a, b) => compare(a.component, b.component) || compare(a.pin, b.pin));
    return { id, name, terminals: endpoints, ...("status" in net && { status: net.status }) };
  });
  components.forEach((part, i) => {
    const path = `$.components[${i}]`;
    const symbol = resolve(symbols, part.symbol, path);
    const attached = new Set<string>();
    for (const pin of symbol.pins) {
      const connection = connected.get(part.id + ":" + pin.id);
      if (!connection) throw new InvalidCircuit("open", path, part.ref + "." + pin.number + " is unassigned",
        `Add component ${part.id} and pin ${pin.id} to one net. Intentional opens are unsupported.`);
      if (attached.has(connection.net)) throw new InvalidCircuit("shunt", path, "Both pins on " + connection.net,
        "Connect the two terminals of " + part.ref + " to distinct nets.");
      attached.add(connection.net);
    }
  });

  const constrained = new Map<string,string>();
  const constraints = d.constraints.map(({ id, net, maxPins }, i) => {
    const path = `$.constraints[${i}]`;
    const target = resolve(nets, net, path + ".net");
    unique(constrained, net, path + ".net");
    if (target.terminals.length > maxPins) throw new InvalidCircuit("max-pins", path, target.name + " exceeds " + maxPins + " terminals",
      "Check net membership or revise the declared limit.");
    return { id, net, maxPins };
  });

  return {
    version: d.version, project: d.project, symbols: symbols.sort(byId), footprints: footprints.sort(byId),
    components: components.sort(byId), nets: nets.sort(byId), constraints: constraints.sort(byId),
    connections: [...connected.values()].sort(byId),
  };
}

export function readCircuit(
  ticket: Request, bytes: Uint8Array, resource: SourceId = sourceId("circuit.json"),
): Promise<Result<LogicalDesign>> {
  return read(ticket, bytes, resource, false);
}

export function readProjectCircuit(ticket: Request, bytes: Uint8Array, resource: SourceId): Promise<Result<AuthorDesign>> {
  return read(ticket, bytes, resource, true);
}

function read(ticket: Request, bytes: Uint8Array, resource: SourceId, allowV2: false): Promise<Result<LogicalDesign>>;
function read(ticket: Request, bytes: Uint8Array, resource: SourceId, allowV2: true): Promise<Result<AuthorDesign>>;
async function read(ticket: Request, bytes: Uint8Array, resource: SourceId, allowV2: boolean): Promise<Result<AuthorDesign>> {
  const current = request(ticket.project, ticket.epoch, ticket.sequence);
  let origin: Origin | undefined;
  try {
    if (bytes.length > 262144) throw new InvalidCircuit("size", "$", "Circuit exceeds 256 KiB", "Reduce input to one small sheet.");
    // Own the bytes before the first await, even for Node Buffer subarrays.
    const copy = new Uint8Array(bytes);
    const hash = await sha256(copy);
    const data = decode(copy, allowV2);
    origin = { hash, source: sourceId(resource), format: "circuit-json", formatVersion: data.version };
    if (current.project !== data.project) throw new InvalidCircuit("project", "$.project",
      "Wrong project for this request", "Open the intended project or correct the project ID.");
    const logical = normalize(data);
    const origins = [origin];
    return { ok: true, diagnostics: [], snapshot: {
      contractVersion: 1, revision: await revision(current, origins), origins, data: logical,
    } };
  } catch (error) {
    if (!(error instanceof InvalidCircuit)) throw error;
    return { ok: false, request: current, diagnostics: [{
      severity: "error", code: error.code, message: error.message, remedy: error.remedy, ...(origin && { origin }),
    }] };
  }
}
