import { chooseProject, nativeBridge, type Core } from "./bridge.ts";
import type { Project } from "../../packages/ui/project.ts";

export function install(open: (project: Project) => void, json: HTMLButtonElement) {
  const core = (window as Window & { __TAURI__?: { core: Core } }).__TAURI__?.core;
  if (!core) return;
  const host = nativeBridge(core);
  const folder = document.createElement("button");
  folder.textContent = "Open folder";
  folder.title = "Watch drawing.json in a local folder (Ctrl/⌘ O)";
  folder.setAttribute("aria-keyshortcuts", "Control+O Meta+O");
  json.before(folder);

  const mode = document.querySelector("footer small")!;
  let watching = false;
  function update() {
    // The independent 3D inspector has its own input and camera.
    folder.hidden = json.hidden;
    mode.textContent = watching && !json.hidden ? "Watch · Read only" : "Read only";
  }
  new MutationObserver(update).observe(json, { attributes: true, attributeFilter: ["hidden"] });

  const pending = document.createElement("dialog");
  pending.setAttribute("aria-label", "Open folder");
  document.body.append(pending);
  pending.onclose = () => folder.focus({ preventScroll: true });
  folder.onclick = async () => {
    if (pending.open) return;
    pending.textContent = "Choose a folder containing drawing.json";
    pending.oncancel = e => e.preventDefault(); // The native chooser owns Escape.
    pending.showModal();
    try {
      const project = await chooseProject(host);
      if (project) {
        open({ ...project, watch(refresh) {
          const stop = project.watch!(refresh);
          watching = true;
          update();
          return () => { stop(); watching = false; update(); };
        } });
      }
      pending.close();
    } catch {
      pending.textContent = "Cannot watch this folder. Choose a readable local project directory.";
      const close = document.createElement("button");
      close.textContent = "Close";
      close.onclick = () => pending.close();
      pending.append(document.createElement("p"), close);
      pending.oncancel = null;
      close.focus();
    }
  };
  document.addEventListener("keydown", event => {
    if (event.isComposing || event.repeat || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "o" ||
        json.hidden || document.querySelector("dialog[open], #popup:not([hidden])")) return;
    event.preventDefault();
    folder.click();
  });
}
