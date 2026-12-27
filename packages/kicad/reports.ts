import type { Diagnostic, Origin } from "../contracts/index.ts";
import { normalizeUuid } from "./model.ts";
import { children, field, need, optional, parse } from "./sexpr.ts";
import type { Board } from "./board.ts";

export function netlist(bytes: Uint8Array) {
  const root = parse(bytes);
  if (root.tag !== "export" || field(root, "version") !== "E") throw Error("Unsupported netlist");
  const references = new Set<string>();
  const parts = children(need(root, "components"), "comp").map(comp => {
    const ref = field(comp, "ref");
    if (!ref || references.has(ref)) throw Error("Ambiguous component");
    references.add(ref);
    return { ref, value: field(comp, "value"), footprint: optional(comp, "footprint"),
      path: field(need(comp, "sheetpath"), "tstamps") };
  });
  const seen = new Set<string>();
  const terminals = children(need(root, "nets"), "net").flatMap(net => {
    const name = field(net, "name");
    return children(net, "node").map(node => {
      const ref = field(node, "ref"), pin = field(node, "pin");
      const key = JSON.stringify([ref, pin]);
      if (!references.has(ref) || !pin || seen.has(key)) throw Error("Invalid netlist terminal");
      seen.add(key);
      return { ref, pin, net: name };
    });
  });
  return { parts, terminals };
}

// Physical duplicates on one net represent one logical terminal. Retain
// conflicting net assignments, unconnected-* nets and unknown references.
export function compareTerminals(board: Board, logical: ReturnType<typeof netlist>) {
  const row = (ref: string | undefined, pin: string, net: string) => JSON.stringify([ref, pin, net]);
  const expected = new Set(logical.terminals.map(t => row(t.ref, t.pin, t.net)));
  const actual = new Set(board.footprints.flatMap(fp =>
    fp.pads.filter(p => p.net).map(p => row(fp.ref, p.pin, p.net))));
  return { missing: [...expected].filter(x => !actual.has(x)), extra: [...actual].filter(x => !expected.has(x)) };
}

function record(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("Expected report object");
  return item as Record<string, unknown>;
}
function list(item: unknown): unknown[] {
  if (!Array.isArray(item)) throw Error("Missing report array");
  return item;
}
function string(item: unknown): string {
  if (typeof item !== "string" || !item) throw Error("Missing report text");
  return item;
}

export type Finding = Diagnostic & {
  section: string; sheet: string | undefined; excluded: boolean;
  items: { uuid: string; description: string; xMm: number; yMm: number }[];
};

export function readReport(bytes: Uint8Array, expected: {
  kind: "erc" | "drc"; version: string; file: string; status: number;
  origin: Origin; sheets: ReadonlyMap<string, Origin>;
}) {
  const input = record(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
  const { kind, version, file, status, sheets } = expected;
  const severities = list(input.included_severities).map(string);
  if (input.$schema !== "https://schemas.kicad.org/" + kind + ".v1.json" ||
      input.source !== file || input.kicad_version !== version || !/^10\.0\.\d+$/.test(version) ||
      input.coordinate_units !== "mm" || !severities.includes("warning") || !severities.includes("error")) {
    throw Error("Report identity, version, units or severity coverage mismatch");
  }
  const date = string(input.date);
  const ignored = list(input.ignored_checks).map(record).map(check =>
    ({ key: string(check.key), description: string(check.description) }));
  const findings: Finding[] = [];
  function collect(section: string, entries: unknown, origin: Origin, sheet?: string) {
    for (const v of list(entries).map(record)) {
      const severity = v.severity;
      if (severity !== "warning" && severity !== "error") throw Error("Unexpected severity");
      if (v.excluded !== undefined && typeof v.excluded !== "boolean") throw Error("Invalid exclusion");
      const items = list(v.items).map(record).map(i => {
        const pos = record(i.pos);
        if (typeof pos.x !== "number" || !Number.isFinite(pos.x) ||
            typeof pos.y !== "number" || !Number.isFinite(pos.y)) throw Error("Invalid item position");
        return { uuid: normalizeUuid(string(i.uuid)), description: string(i.description), xMm: pos.x, yMm: pos.y };
      });
      findings.push({ code: "kicad." + kind + "." + string(v.type), severity,
        message: string(v.description), origin, section, sheet, excluded: v.excluded === true, items });
    }
  }
  if (kind === "drc") {
    for (const section of ["violations", "unconnected_items", "schematic_parity"]) {
      collect(section, input[section], expected.origin);
    }
  } else {
    const pending = new Map(sheets);
    if (!pending.size) throw Error("Missing expected sheets");
    for (const sheet of list(input.sheets).map(record)) {
      const path = string(sheet.uuid_path).toLowerCase();
      string(sheet.path);
      const origin = pending.get(path);
      if (!origin) throw Error("Unexpected sheet");
      pending.delete(path);
      collect("violations", sheet.violations, origin, path);
    }
    if (pending.size) throw Error("Missing sheet report");
  }
  if (status !== (findings.some(f => !f.excluded) ? 5 : 0)) throw Error("Exit status disagrees with report");
  return { findings, ignored, date, severities };
}
