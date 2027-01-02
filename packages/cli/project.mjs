import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parse, ProjectError } from "../project/check.ts";
import { inspectionManifest, inspectProject, resourceLimit, totalLimit } from "../project/inspection.ts";
import { compileProject, readProject, readView, toView } from "../project/index.ts";

export const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const limit = 256 * 1024;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const problem = (code, file, message) => ({ severity: "error", code, file, message });

export function openRoot(path) {
  const root = realpathSync(path);
  const identity = lstatSync(root);
  function checkRoot() {
    if (!identity.isDirectory() || !same(identity, lstatSync(root)) || realpathSync(root) !== root)
      throw Error("Project root replaced");
  }
  return { root, checkRoot };
}

// Only invoked on names accepted by the manifest allowlist below. Check
// each parent as well as the descriptor, before and after a bounded read.
function resource({ root, checkRoot }, file, max) {
  const path = join(root, file);
  function checkPath() {
    checkRoot();
    let dir = root;
    for (const name of file.split("/").slice(0, -1)) {
      dir = join(dir, name);
      if (!lstatSync(dir).isDirectory()) throw Error();
    }
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) throw Error();
    return stat;
  }
  let fd;
  try {
    const stat = checkPath();
    if (stat.size > max) throw problem("host.size", file, max === limit ? "Resource exceeds 256 KiB" : "Inspection byte budget exceeded");
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!same(stat, fstatSync(fd)) || !same(stat, checkPath())) throw Error();
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count);
      if (!n) break;
      count += n;
    }
    const end = checkPath();
    if (count !== stat.size || !same(stat, end) || stat.ctimeMs !== end.ctimeMs) throw Error();
    return bytes.subarray(0, count);
  } catch (e) {
    if (e.code === "host.size") throw e;
    throw problem(e.code === "ENOENT" ? "host.missing" : "host.unreadable", file,
      "Expected a stable, regular project file without links");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function capture(root) {
  const paths = new Map([["manifest", "zpg.json"]]);
  const bytes = new Map();
  let product, issue, inspection = false, remaining = totalLimit;
  function read(file) {
    const data = resource(root, file, inspection ? Math.min(remaining, resourceLimit) : limit);
    if (inspection) remaining -= data.length;
    bytes.set(file, data);
    return data;
  }
  try {
    const m = parse(read("zpg.json"));
    if (typeof m?.product === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(m.product)) product = m.product;
    function declare(key, file) {
      if (paths.has(key)) throw Error();
      paths.set(key, file);
    }
    if (m.version === 3) {
      inspection = true;
      for (const row of inspectionManifest(m).boards)
        for (const file of row.files) declare(file.source, file.path);
    } else {
      if (!Array.isArray(m.circuits) || m.circuits.length > 32 ||
          !Array.isArray(m.boards) || m.boards.length > 16) throw Error();
      for (const row of m.circuits) {
        if (typeof row.file !== "string" || !/^circuits\/[a-z][a-z0-9-]{0,31}\.json$/.test(row.file)) throw Error();
        declare("circuit:" + row.id, row.file);
      }
      for (const row of m.boards) {
        if (typeof row.id !== "string" || !/^[a-z][a-z0-9-]{0,19}$/.test(row.id) ||
            row.file !== "boards/" + row.id + "/board.json") throw Error();
        declare("board:" + row.id, row.file);
      }
      if (m.assembly !== undefined) {
        if (m.assembly !== "assembly.json") throw Error();
        declare("assembly", m.assembly);
      }
    }
    for (const file of paths.values()) {
      if (!bytes.has(file)) {
        try { read(file); } catch (error) { issue ??= error; }
      }
    }
  } catch (error) {
    issue = error.file ? error : problem("project.manifest", "zpg.json",
      error.diagnostic?.message ?? "Check JSON and resource declarations");
  }
  const fingerprint = hash(JSON.stringify([issue, [...bytes].map(([key, data]) => [key, hash(data)])]));
  return { product, paths, bytes, issue, fingerprint, inspection };
}

export async function inspect(input, ticket, signal) {
  const { paths, bytes } = input;
  let failures = input.issue ? [input.issue] : [];
  if (!failures.length) {
    try {
      if (input.inspection) {
        const view = await inspectProject(bytes.get("zpg.json"), bytes, ticket, signal);
        const diagnostics = view.boards.flatMap(b => [
          ...b.warnings, b.correspondence, "native-not-run",
        ].map(code => ({ severity:"warning", code:"inspection." + code, object:b.id,
          file: paths.get("board:" + b.id) ?? paths.get("prepared:" + b.id) })));
        return { view, report: {
          status:"incomplete", native:"not-run", revision:view.revision, diagnostics,
          inputs:view.origins.map(({ source, hash }) => ({ source, file:paths.get(source), hash })),
          boards:view.boards.map(b => ({
            id:b.id, correspondence:b.correspondence, components:b.parts.length, footprints:b.footprints.length,
            pads:b.footprints.reduce((sum,f) => sum + f.pads.length,0), nets:b.nets.length,
            traces:b.traces.length, vias:b.vias.length, zones:b.zones.length,
          })),
        } };
      }
      const project = await readProject(bytes.get("zpg.json"), bytes, ticket);
      const view = readView(JSON.stringify(toView(await compileProject(project))));
      const diagnostics = view.diagnostics.map(d => {
        if (d.category === "intent") {
          const net = view.nets.find(n => n.id === d.object);
          const block = project.blocks.find(b => b.id === net.sources[0].split(":")[0]);
          return { ...d, file: paths.get("circuit:" + block.circuit) };
        }
        const board = view.boards.find(b => "board:" + b.id === d.object || b.nets.some(n => n.id === d.object) ||
          b.copper.some(c => c.id === d.object));
        const file = board ? paths.get("board:" + board.id) :
          d.category === "assembly" && paths.has("assembly") ? "assembly.json" : "zpg.json";
        return { ...d, file };
      });
      const report = {
        status: diagnostics.some(d => ["intent", "assignment", "continuity", "assembly"].includes(d.category)) ? "incomplete" : "valid",
        revision: view.revision, native: "not-run", diagnostics,
        inputs: project.origins.map(({ source, hash }) => ({ source, file: paths.get(source), hash })),
        references: view.parts.map(({ id, ref, value, board }) => ({ id, ref, value, board })),
        boards: view.boards.map(b => ({
          id: b.id, correspondence: "matched",
          nets: b.nets.map(({ id, groups }) => ({
            id, name: view.nets.find(n => n.id === id).name, count: groups.length, groups,
          })),
        })),
      };
      return { view, report };
    } catch (error) {
      failures = error instanceof ProjectError ? error.diagnostics.map(d => ({
        ...problem(d.code, paths.get(d.origin?.source) ?? "zpg.json", [d.message, d.remedy].filter(Boolean).join(" ")),
        ...(d.remedy && { remedy: d.remedy }),
      })) : [problem("project.invalid", "zpg.json", "Invalid project data")];
    }
  }
  return { report: { status: "invalid", native: "not-run", diagnostics: failures } };
}

export function assertCurrent(root, input) {
  if (capture(root).fingerprint !== input.fingerprint) throw Error("Project changed. Retry with current files.");
}
