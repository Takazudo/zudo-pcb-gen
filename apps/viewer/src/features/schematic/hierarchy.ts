// Metadata only. No file reader, picker or import path is authorized here.
type SelectionFile = Pick<File, "name" | "size"> & {
  readonly webkitRelativePath?: string;
  readonly relativePath?: string;
  readonly path?: string;
};

const maxSheets = 16;
const maxFiles = maxSheets + 3; // board, netlist and evidence
const maxBytes = 16 * 1024 * 1024;
const maxReceipt = 256 * 1024;
const receiptSuffix = ".receipt.json"; // provisional name only, no receipt format

function reject(reason: string, message: string) {
  return { ok: false, status: "rejected", code: "viewer.hierarchy." + reason, message } as const;
}

// An optional independent byte count per entry can disprove declared sizes.
// Matching counts never establish content, source closure or provenance.
export function preflightHierarchy(files: ArrayLike<SelectionFile>, measuredSizes?: ArrayLike<number>) {
  const count = files.length;
  if (!Number.isSafeInteger(count) || count < 1 || count > maxFiles)
    return reject("count", "Select at most 19 files for one project.");
  if (measuredSizes && measuredSizes.length !== count)
    return reject("size", "Expected one measured byte count per selected file.");

  // Index the bounded selection directly. Never spread or iterate a FileList.
  const names = new Map<string, string>();
  let board = "", netlist = "", receipt = "", sheets = 0, total = 0;
  for (let i = 0; i < count; i++) {
    const file = files[i];
    if (!file) return reject("selection", "Missing file metadata. Select the group again.");
    const { name, size } = file;
    if (typeof name !== "string" || name.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) ||
        name.includes("..") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name) ||
        [file.webkitRelativePath, file.relativePath, file.path].some(p => p !== undefined && p !== "" && p !== name))
      return reject("name", "Use flat project filenames of up to 128 ASCII characters without paths.");
    const key = name.toLowerCase();
    if (names.has(key)) return reject("duplicate", "Remove duplicate or case-conflicting filenames.");
    names.set(key, name);

    if (!Number.isSafeInteger(size) || size <= 0 || (measuredSizes && measuredSizes[i] !== size))
      return reject("size", "Expected a nonempty file with a consistent byte count for " + name + ".");
    if (size > maxBytes - total) return reject("budget", "The entire selection must fit within 16 MiB.");
    total += size;

    if (name.endsWith(".kicad_sch")) {
      if (++sheets > maxSheets) return reject("sheets", "Select at most 16 schematic files including the root.");
    } else if (name.endsWith(".kicad_pcb")) {
      if (board) return reject("board", "Select exactly one board.");
      board = name;
    } else if (name.endsWith(".net")) {
      if (netlist) return reject("netlist", "Select exactly one resolved netlist.");
      netlist = name;
    } else if (name.endsWith(receiptSuffix)) {
      if (receipt) return reject("receipt", "Select exactly one export receipt.");
      if (size > maxReceipt) return reject("receipt", "The export receipt must fit within 256 KiB.");
      receipt = name;
    } else return reject("type", "Select only schematic, board, .net and .receipt.json files.");
  }

  if (!board) return reject("board", "Select one matching .kicad_pcb board.");
  const stem = board.slice(0, -".kicad_pcb".length);
  const root = stem + ".kicad_sch";
  if (stem.length + receiptSuffix.length > 128)
    return reject("name", "The board stem must leave room for the .receipt.json suffix within 128 characters.");
  if (names.get(root.toLowerCase()) !== root) return reject("root", "Select the exact root schematic " + root + ".");
  if (netlist !== stem + ".net")
    return reject("netlist", "Missing " + stem + ".net. Select the resolved KiCad vE S-expression netlist " +
      "exported from the same revision. Child sheets cannot supply its pin assignments.");
  if (receipt !== stem + receiptSuffix)
    return reject("evidence", "Missing " + stem + receiptSuffix + ". Supply independent export-time revision evidence.");
  if (sheets < 2) return reject("sheets", "Select the root and its child sheets for hierarchy inspection.");
  return { ok: false, status: "blocked", code: "viewer.hierarchy.unsupported",
    message: "Hierarchy import is unsupported. File contents, sheet references and export provenance remain unverified." } as const;
}
