import type { LogicalDesign, SymbolDefinition } from "../circuit/index.ts";
import { objectId, type Diagnostic, type Origin } from "../contracts/index.ts";

type Member = {
  kind: SymbolDefinition["kind"];
  // Only explicitly named synthetic members have generated artwork.
  artwork?: string;
};

const pair = (offset: string, size: string) => [
  `(pad "1" smd rect (at -${offset} 0) (size ${size}) (layers "F.Cu" "F.Paste" "F.Mask"))`,
  `(pad "2" smd rect (at ${offset} 0) (size ${size}) (layers "F.Cu" "F.Paste" "F.Mask"))`,
].join("\n  ");

// Never infer a library member from pin count, reference or filename.
const catalog = new Map<string, Member>([
  ["ZudoSynthetic:R_Wide", { kind: "resistor", artwork: pair("1.5", "1 1.5") }],
  ["ZudoSynthetic:R_Narrow", { kind: "resistor", artwork: pair("1", "0.8 1") }],
  ["ZudoSynthetic:C_Narrow", { kind: "capacitor", artwork: pair("1", "0.8 1.2") }],
  ["ZudoSynthetic:TestPad", { kind: "testpoint", artwork:
    '(pad "1" smd circle (at 0 0) (size 1.5 1.5) (layers "F.Cu" "F.Mask"))' }],
  ["Resistor_SMD:R_0805_2012Metric", { kind: "resistor" }],
  ["Resistor_SMD:R_0603_1608Metric", { kind: "resistor" }],
  ["Capacitor_SMD:C_0603_1608Metric", { kind: "capacitor" }],
  ["TestPoint:TestPoint_Pad_D1.0mm", { kind: "testpoint" }],
]);

function moduleText(name: string, artwork: string) {
  return `(footprint "${name}" (version 20240108) (generator zudo_pcb_gen)
  (layer "F.Cu")
  (descr "Synthetic connectivity example only. Unqualified pad geometry.")
  (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "${name}" (at 0 2 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))
  (attr smd)
  ${artwork})
`;
}

export function checkFootprints(circuit: Pick<LogicalDesign, "footprints" | "components" | "symbols">, origin: Origin) {
  const diagnostics: Diagnostic[] = [];
  for (const fp of circuit.footprints) {
    const member = catalog.get(fp.libraryId);
    const object = objectId("footprint:" + fp.id);
    const incompatible = circuit.components.find(c => c.footprint === fp.id &&
      circuit.symbols.find(s => s.id === c.symbol)!.kind !== member?.kind);
    if (!member || incompatible || fp.pads.join("") !== (member.kind === "testpoint" ? "1" : "12")) {
      const reason = !member ? "unsupported library member" : incompatible ?
        "incompatible with " + incompatible.ref : "declared pads disagree with the member";
      const error: Diagnostic = {
        code: "compiler.footprint", severity: "error", origin, object,
        message: `Footprint ${fp.id} (${fp.libraryId}) — ${reason}.`,
        remedy: "Choose an exact supported library ID whose symbol kind and pad numbers match the declaration.",
      };
      return { ok: false as const, error };
    }

    if (!member.artwork) {
      const [library, name] = fp.libraryId.split(":");
      diagnostics.push({
        code: "compiler.external-footprint", severity: "warning", origin, object,
        message: `External footprint ${fp.libraryId} is neither bundled nor verified.`,
        remedy: `Verify ${library}.pretty/${name}.kicad_mod under KiCad 10's footprint directory and run ERC.`,
      });
    }
  }
  return { ok: true as const, diagnostics };
}

export function footprintFiles(circuit: LogicalDesign, origin: Origin) {
  const result = checkFootprints(circuit, origin);
  if (!result.ok) return result;
  const libraries = new Map<string, string>();
  const modules: { name: string; text: string }[] = [];
  for (const fp of circuit.footprints) {
    const member = catalog.get(fp.libraryId)!;
    const [library, name] = fp.libraryId.split(":") as [string, string];
    if (member.artwork) {
      libraries.set(library, "${KIPRJMOD}/" + library + ".pretty");
      modules.push({ name: library + ".pretty/" + name + ".kicad_mod", text: moduleText(name, member.artwork) });
    } else {
      libraries.set(library, "${KICAD10_FOOTPRINT_DIR}/" + library + ".pretty");
    }
  }
  const entries = Array.from(libraries, ([library, uri]) =>
    `(lib (name "${library}") (type "KiCad") (uri "${uri}") (options "") (descr ""))`);
  const table = `(fp_lib_table (version 7)\n  ${entries.join("\n  ")})\n`;
  return { ...result, table, modules };
}
