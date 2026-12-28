import { digest, indexObjects, isCurrent, objectId, request, revision, sourceId,
  type Diagnostic, type ObjectId, type ProjectId, type Snapshot, type SnapshotReader } from "../contracts/index.ts";

// A display projection. Coordinates are illustration units in a 640 × 400 frame.
export type Pin = { label: string; x: number; y: number };
export type Net = { id: ObjectId; name: string; layer: "F.Cu" | "B.Cu"; pins: Pin[] };
export type Drawing = { title: string; nets: Net[] };
export interface Project extends SnapshotReader<Drawing> {
  id: ProjectId;
  watch?(invalidate: () => void): () => void;
}

function label(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 160) throw Error("Invalid label");
  return value;
}

export function parseDrawing(json: string): Drawing {
  const data = JSON.parse(json);
  if (data.version !== 1 || !Array.isArray(data.nets) || data.nets.length > 128)
    throw Error("Expected viewer snapshot v1 with up to 128 nets");
  const nets = data.nets.map((net: Net): Net => {
    if (!["F.Cu", "B.Cu"].includes(net.layer) || !Array.isArray(net.pins)
        || net.pins.length < 2 || net.pins.length > 64) throw Error("Invalid layer or path");
    return { id: objectId(net.id), name: label(net.name), layer: net.layer,
      pins: net.pins.map(({label: name, x, y}) => {
        if (![x,y].every(Number.isFinite) || x < 0 || x > 640 || y < 0 || y > 400)
          throw Error("Pin outside drawing");
        return { label: label(name), x, y };
      }) };
  });
  indexObjects(nets);
  return { title: label(data.title), nets };
}

export function browserProject(id: ProjectId, load: () => Promise<ArrayBuffer>): Project {
  return { id, async read(ticket) {
    try {
      const bytes = await load();
      if (bytes.byteLength > 1024 * 1024) throw Error("Snapshot exceeds 1 MiB");
      const data = parseDrawing(new TextDecoder("utf8", { fatal: true }).decode(bytes));
      const hash = digest(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        n => n.toString(16).padStart(2, "0")).join(""));
      const origins = [{ source: sourceId("drawing"), hash, format: "drawing", formatVersion: "1" }];
      return { ok: true, snapshot: { data, origins, contractVersion: 1,
        revision: await revision(ticket, origins) }, diagnostics: [] };
    } catch (error) {
      return { ok: false, request: ticket, diagnostics: [{ code: "viewer.invalid",
        severity: "error", message: error instanceof Error ? error.message : "Read failed" }] };
    }
  }};
}

export class Session {
  project?: Project;
  snapshot: Snapshot<Drawing> | undefined;
  selected: ObjectId | undefined;
  diagnostics: readonly Diagnostic[] = [];
  status = "";
  current = false;
  private epoch = 0;
  private sequence = 0;
  private controller?: AbortController;
  private stop: (() => void) | undefined;
  changed: (phase:"reading"|"settled")=>void = () => {};

  open(project: Project) {
    this.dispose();
    this.project = project;
    this.snapshot = this.selected = undefined;
    this.sequence = 0;
    const epoch = this.epoch;
    this.stop = project.watch?.(() => { if (epoch === this.epoch) void this.refresh(); });
    return this.refresh();
  }

  dispose() {
    this.current = false;
    this.epoch++;
    this.controller?.abort();
    this.stop?.();
    this.stop = undefined;
  }

  async refresh() {
    const project = this.project;
    if (!project) return;
    const ticket = request(project.id, this.epoch, ++this.sequence);
    const active = () => this.epoch === ticket.epoch && this.sequence === ticket.sequence;
    this.controller?.abort();
    this.controller = new AbortController();
    this.current = false;
    this.status = this.snapshot ? "Refreshing…" : "Loading…";
    this.diagnostics = [];
    this.changed("reading");
    try {
      const result = await project.read(ticket, this.controller.signal);
      if (!active()) return;
      if (!isCurrent(ticket, result.ok ? result.snapshot.revision : result.request))
        throw Error("Revision mismatch");
      this.diagnostics = result.diagnostics;
      if (!result.ok) throw Error(result.diagnostics[0].message);
      const next = result.snapshot;
      if (next.contractVersion !== 1) throw Error("Unknown snapshot version");
      const objects = indexObjects(next.data.nets);
      const removed = this.selected && !objects.has(this.selected);
      if (removed) this.selected = undefined;
      this.snapshot = next;
      this.current = true;
      this.status = removed ? "Selection removed" : "Current";
    } catch (error) {
      if (!active()) return;
      this.status = (this.snapshot ? "Stale · " : "Invalid · ") +
        (error instanceof Error ? error.message : "Read failed");
    }
    this.changed("settled");
  }
}
