import type { Previous } from "../board-generator/index.ts";
import type { Request } from "../contracts/index.ts";
import { defaults, route, type Rules, type Stroke } from "./index.ts";

type Bend = Stroke["bends"][number];

// One fixed source and start pad per gesture. A host discards the gesture
// on project invalidation. No edit ever changes the committed project.
export function startRoute(ticket: Request, previous: Previous, from: string, rules: Rules = defaults) {
  const source = structuredClone({ ticket, previous, rules });
  const bends: Bend[] = [];
  const undone: Bend[] = [];
  let pending: AbortController | undefined;
  let closed = false;
  function invalidate() {
    if (closed) throw Error("Route gesture ended");
    pending?.abort();
    pending = undefined;
  }
  return {
    get bends() { return structuredClone(bends); },
    add(bend: Bend) {
      invalidate();
      if (bends.length >= 32) throw Error("Too many bends");
      bends.push(structuredClone(bend));
      undone.length = 0;
    },
    undo() {
      invalidate();
      const bend = bends.pop();
      if (bend) undone.push(bend);
    },
    redo() {
      invalidate();
      const bend = undone.pop();
      if (bend) bends.push(bend);
    },
    async preview(to: string) {
      invalidate();
      const controller = pending = new AbortController();
      try {
        const result = await route(source.ticket, source.previous, {
          rules: source.rules, stroke: { from, to, bends }, signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        return result;
      } catch (error) {
        controller.signal.throwIfAborted();
        throw error;
      } finally {
        if (pending === controller) pending = undefined;
      }
    },
    cancel() {
      invalidate();
      closed = true;
    },
  };
}
