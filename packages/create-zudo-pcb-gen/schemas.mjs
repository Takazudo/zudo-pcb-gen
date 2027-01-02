// Editor hints. The installed project reader owns semantic and cross-file checks.
const string = { type: "string" };
const id = { ...string, pattern: "^[a-z][a-z0-9-]{0,31}$" };
const scope = { ...string, pattern: "^[a-z][a-z0-9-]{0,19}$" };
const mm = { ...string, description: "Exact decimal millimetres" };
const list = (items, maxItems, minItems = 0) => ({ type: "array", items, maxItems, minItems });
const record = (required, optional = {}) => ({
  type: "object", properties: { ...required, ...optional }, required: Object.keys(required), additionalProperties: false,
});
const schema = fields => ({ $schema: "https://json-schema.org/draft/2020-12/schema", ...fields });
const version = { const: 1 };
const pair = record({ from: string, to: string });
const endpoint = list(mm, 2, 2);
const vector = list(mm, 3, 3);
const route = { id, net: string };
const bounds = record({ start: endpoint, end: endpoint });
const files = record({ id, file: string });
const map = additionalProperties => ({ type: "object", propertyNames: id, additionalProperties });

export const schemas = {
  zpg: schema(record({
    version: { enum: [1, 2] }, product: id, circuits: list(files, 32, 1), boards: list(files, 16),
    blocks: list(record({ id: scope, circuit: id }, {
      board: scope, refs: map(string), assignments: map({ anyOf: [scope, { type: "null" }] }),
      ports: list(record({ id, component: id, pin: id, net: id }), 32),
    }), 32, 1),
    sheets: list(record({ id: scope, parts: list(string, 256, 1) }, { title: string }), 64),
  }, {
    assembly: { const: "assembly.json" }, links: list(record({ id, ...pair.properties }), 128),
    settings: { ...record({}, {
      models: list(record({ part: string, library: string, size: vector }), 256),
      notices: { ...record({}, {
        spacing: { ...mm, description: "Exact decimal millimetres, above 0 and up to 10" },
        looseCopper: { const: true }, viaInPad: { const: true },
      }), minProperties: 1 },
    }), minProperties: 1 },
  })),
  board: schema(record({
    version, outline: bounds, stackup: record({ layers: { const: ["F.Cu", "B.Cu"] }, thickness: mm }),
    placements: list(record({ component: string, at: endpoint, clockwise: { enum: [0, 90, 180, 270] } }), 32),
    segments: list(record({ ...route, ...bounds.properties, layer: { enum: ["F.Cu", "B.Cu"] }, width: mm }), 1024),
    vias: list(record({ ...route, at: endpoint, diameter: mm, drill: mm }), 1024),
  })),
  assembly: schema(record({
    version, pairs: list(pair, 256),
    instances: list(record({ id: scope, design: scope }, {
      transform: record({ origin: vector, translation: vector },
        { rotation: list(list({ enum: [-1, 0, 1] }, 3, 3), 3, 3) }),
    }), 64, 1),
  })),
};
