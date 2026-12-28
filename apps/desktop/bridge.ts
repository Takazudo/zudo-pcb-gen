import { projectId } from "../../packages/contracts/index.ts";
import { browserProject, type Project } from "../../packages/ui/project.ts";

// The native dialog holds paths. Only an opaque session handle crosses IPC.
export interface Bridge {
  choose(changed: () => void): Promise<number | null>;
  read(id: number): Promise<[number, string]>;
  generation(id: number): Promise<number>;
  close(id: number): Promise<void>;
}

export interface Core {
  invoke<T>(command: string, args: Record<string, unknown>): Promise<T>;
  Channel: new (callback: () => void) => unknown;
}

export function nativeBridge(core: Core): Bridge {
  return {
    choose: changed => core.invoke("pick_project", { changed: new core.Channel(changed) }),
    read: id => core.invoke("read_project", { id }),
    generation: id => core.invoke("generation", { id }),
    close: id => core.invoke("close_project", { id }),
  };
}

function settle(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 120);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function chooseProject(host: Bridge): Promise<Project | null> {
  let invalidate: (() => void) | undefined;
  const handle = await host.choose(() => invalidate?.());
  if (handle === null) return null;
  const id = projectId("desktop-" + handle);
  return {
    id,
    watch(refresh) {
      invalidate = refresh;
      return () => {
        invalidate = undefined;
        void host.close(handle).catch(() => {});
      };
    },
    async read(ticket, signal) {
      if (ticket.project !== id) throw Error("Project changed");
      // Session advances sequence and aborts the last read immediately,
      // before waiting for the trailing edge of a save burst.
      await settle(signal);
      try {
        const [version, text] = await host.read(handle);
        signal.throwIfAborted();
        // Rust returns a strict UTF-8 string including any BOM and CRLF.
        // Recover the original bytes for the shared parser and revision.
        const bytes = new TextEncoder().encode(text);
        const reader = browserProject(id, async () => bytes.buffer);
        const result = await reader.read(ticket, signal);
        signal.throwIfAborted();
        if (await host.generation(handle) !== version)
          throw Error("Drawing changed while reading");
        return result;
      } catch (error) {
        if (error instanceof Error) throw error;
        throw Error(typeof error === "string" ? error : "Project read failed");
      }
    },
  };
}
