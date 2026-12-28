// Node-only integration harness for trusted, reviewed synthetic inputs.
// Never expose this module as a browser command or a path-taking IPC endpoint.
import childProcess from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Generated, Request } from "../contracts/index.ts";
import { encode, hash } from "./model.ts";
import { importProject, type Files } from "./project.ts";
import { compareTerminals, netlist, readReport } from "./reports.ts";

const binary = process.platform === "win32" ? "kicad-cli.exe" : "kicad-cli";
const locations = process.platform === "win32" ? ["C:\\Program Files\\KiCad\\10.0\\bin"] :
  ["/usr/bin", "/usr/local/bin", "/Applications/KiCad/KiCad.app/Contents/MacOS"];

// Discovery reports candidates only. The host must independently authorize
// the official binary before invoking it. Do not search the project or cwd.
export async function discover(directories: readonly string[] = locations) {
  const found: string[] = [];
  for (const dir of directories) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, binary);
    try { await access(path, constants.X_OK); found.push(path); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return found;
}

export function checkVersion(version: string) {
  if (!/^10\.0\.\d+$/.test(version)) throw Error("Requires KiCad CLI 10.0.x");
  return version;
}

async function isolated<T>(fn: (cwd: string, env: NodeJS.ProcessEnv) => Promise<T>) {
  const cwd = await mkdtemp(join(tmpdir(), "kicad-check-"));
  try {
    const profile = join(cwd, "profile");
    const config = join(profile, "config");
    const settings = join(config, "10.0");
    const env = { HOME: profile, USERPROFILE: profile, KICAD_CONFIG_HOME: config,
      XDG_CACHE_HOME: join(profile, "cache"), XDG_CONFIG_HOME: config,
      KICAD10_3RD_PARTY: join(profile, "external"), TMPDIR: profile, TMP: profile, TEMP: profile,
      LANG: "C.UTF-8", ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }) };
    for (const dir of [settings, env.XDG_CACHE_HOME, env.KICAD10_3RD_PARTY]) await mkdir(dir, { recursive: true });
    for (const table of ["sym", "fp", "design-block"]) {
      await writeFile(join(settings, table + "-lib-table"), "(" + table.replace("-", "_") + "_lib_table (version 7))\n");
    }
    return await fn(cwd, env);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export type Artifact = { name: string; bytes: Uint8Array; generated: Generated; args: string[]; status: number };

// Opt-in diagnostics contain only fixed commands and validated identifiers.
// A report observed after process failure is never opened or accepted.
export function diagnostics() {
  return {
    version: null as string | null, build: null as string | null,
    commands: [] as { args: string[]; exit: number | null; signal: string | null;
      failure: "cancelled" | "timeout" | "process" | null }[],
    reports: { erc: "not-run", drc: "not-run" } as Record<"erc" | "drc",
      "not-run" | "missing" | "unverified" | "validated" | "unknown">,
  };
}

export async function inspectSynthetic(
  cli: string, ticket: Request, stem: string, inputs: Files,
  options: { refill?: boolean; signal?: AbortSignal; trace?: ReturnType<typeof diagnostics> } = {},
) {
  if (!isAbsolute(cli) || basename(cli) !== binary) throw Error("Expected an authorized absolute KiCad CLI");
  if (!/^[a-zA-Z0-9][\w-]*$/.test(stem)) throw Error("Invalid project stem");
  const files = new Map(Array.from(inputs, ([key, bytes]) => [key, Uint8Array.from(bytes)]));
  for (const key of files.keys()) {
    if (!/^(?:(?:sym|fp)-lib-table|[\w-]+\.kicad_(?:sch|pcb|pro|sym)|[\w-]+\.pretty\/[\w-]+\.kicad_mod)$/.test(key)) {
      throw Error("Unsupported synthetic resource");
    }
  }
  const result = await importProject(ticket, stem, files);
  if (!result.ok) throw Error(result.diagnostics[0].message);
  const { data, revision } = result.snapshot;
  const sch = stem + ".kicad_sch", pcb = stem + ".kicad_pcb";
  if (!data.board || !data.sheets.length) throw Error("Both schematic and board required");
  const layout = data.board;
  for (const lib of data.libraries) {
    if (!/^\$\{KIPRJMOD\}\/[\w-]+\.(?:pretty|kicad_sym)$/.test(lib.uri) || !lib.members.size) {
      throw Error("Only supplied project-local libraries supported");
    }
  }
  if (layout.footprints.some(fp => fp.models.length)) throw Error("External models unsupported");
  return isolated(async (cwd, env) => {
    const trace = options.trace;
    function run(args: string[], check = false) {
      return new Promise<{ stdout: string; status: number }>((resolve, reject) => {
        options.signal?.throwIfAborted();
        childProcess.execFile(cli, args, { cwd, env, killSignal: "SIGKILL", timeout: 180_000, maxBuffer: 4_194_304, signal: options.signal },
          (error, stdout) => {
            const command = { args, exit: !error ? 0 : typeof error.code === "number" ? error.code : null,
              signal: error?.signal ?? null, failure: null };
            if (error && !(check && error.code === 5 && !error.signal && !error.killed)) {
              trace?.commands.push({ ...command, failure: options.signal?.aborted ? "cancelled" :
                error.killed && error.signal === "SIGKILL" ? "timeout" : "process" });
              reject(Error("KiCad invocation failed: " + (error.signal ?? error.code ?? "unknown")));
              return;
            }
            trace?.commands.push(command);
            resolve({ stdout, status: error ? 5 : 0 });
          });
      });
    }
    const version = checkVersion((await run(["version"])).stdout.trim());
    if (trace) {
      trace.version = version;
      const about = (await run(["version", "--format", "about"])).stdout;
      const lines = about.split(/\r?\n/).filter(line => line.startsWith("Version:"));
      const build = lines.length === 1 && /^Version: (10\.0\.\d+(?:\+\d+)?), release build$/.exec(lines[0]!)?.[1];
      if (!build || build.split("+")[0] !== version) throw Error("Unknown KiCad build");
      trace.build = build;
    }
    const flags = ["--format", "json", "--severity-all", "--exit-code-violations"];
    const ercArgs = ["sch", "erc", ...flags, "-o", "erc.json", sch];
    const drcArgs = ["pcb", "drc", "--schematic-parity", ...(options.refill ? ["--refill-zones"] : []),
      ...flags, "-o", "drc.json", pcb];
    const netArgs = ["sch", "export", "netlist", "--format", "kicadsexpr", "-o", "logic.net", sch];
    const svgArgs = ["sch", "export", "svg", "--exclude-drawing-sheet", "-o", "svg/", sch];
    for (const args of [ercArgs, drcArgs, netArgs, svgArgs]) {
      const first = args.findIndex(arg => arg.startsWith("-"));
      const help = (await run([...args.slice(0, first), "--help"])).stdout;
      for (const arg of args.filter(arg => arg.startsWith("--"))) {
        if (!help.includes(arg)) throw Error("CLI lacks " + arg);
      }
    }
    for (const [key, bytes] of files) {
      const path = join(cwd, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: "wx" });
    }
    const artifacts: Artifact[] = [];
    async function capture(name: string, mediaType: string, args: string[], status: number) {
      const path = join(cwd, name);
      const info = await lstat(path);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error("Invalid KiCad export size or type");
      const bytes = new Uint8Array(await readFile(path));
      if (!bytes.length) throw Error("Empty KiCad export");
      const generated = { input: revision, producer: "kicad-cli", version, mediaType,
        optionsHash: await hash(encode(JSON.stringify(args))), outputHash: await hash(bytes) };
      artifacts.push({ name, bytes, generated, args, status });
      return bytes;
    }
    const sheets = new Map(data.sheets.map(s => [s.path, s.origin]));
    async function check(kind: "erc" | "drc", args: string[], file: string) {
      const name = kind + ".json";
      const exists = async () => !!await lstat(join(cwd, name)).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (await exists()) {
        if (trace) trace.reports[kind] = "unverified";
        throw Error("Unexpected pre-existing report");
      }
      let status: number;
      try {
        ({ status } = await run(args, true));
      } finally {
        if (trace) trace.reports[kind] = await exists().then(found => found ? "unverified" : "missing", () => "unknown");
      }
      const bytes = await capture(name, "application/json", args, status);
      const report = readReport(bytes, { kind, file, version, status, sheets, origin: data.documents.get(file)!.origin });
      if (trace) trace.reports[kind] = "validated";
      return report;
    }
    const erc = await check("erc", ercArgs, sch);
    const drc = await check("drc", drcArgs, pcb);
    await run(netArgs);
    const logic = netlist(await capture("logic.net", "text/plain", netArgs, 0));
    await run(svgArgs);
    const images = (await readdir(join(cwd, "svg"))).filter(file => file.endsWith(".svg"));
    if (images.length !== sheets.size) throw Error("Incomplete SVG export");
    for (const file of images.sort()) {
      const bytes = await capture("svg/" + file, "image/svg+xml", svgArgs, 0);
      const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      if (!/<svg\s/.test(text) || !/<\/svg>\s*$/.test(text)) throw Error("Invalid SVG envelope");
    }
    return { version, artifacts, erc, drc, logic, differences: compareTerminals(layout, logic) };
  });
}
