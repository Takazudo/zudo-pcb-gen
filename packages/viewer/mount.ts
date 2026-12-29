import { sameRevision, type Revision } from "../contracts/index.ts";
import { readView } from "../project/validate.ts";
import type { View as ProjectView } from "../project/view.ts";
import { inspector, type View } from "./inspector.ts";

export type Options = {
  data?: ProjectView;
  src?: string;
  board?: string;
  sheet?: string;
  view?: View;
  allowedViews?: View[];
  selected?: string;
  interaction?: Partial<Record<"pan"|"zoom"|"select"|"path",boolean>>;
  theme?: "auto"|"dark"|"light";
  height?: number|string;
  load?: "visible"|"manual"|"eager";
  fullscreen?: { href:string; revision:Revision };
  subscribe?: (notify:(revision:Revision)=>void)=>()=>void;
};

export function mount(root:HTMLElement, options:Options) {
  if ((options.src !== undefined) === (options.data !== undefined)) throw Error("Supply either data or src");
  const host=document.createElement("div");
  host.className="zpg-viewer";
  host.id="zpg-"+crypto.getRandomValues(new Uint32Array(4)).join("-");
  host.dataset.theme=options.theme ?? "dark";
  host.style.height=typeof options.height==="number" ? options.height+"px" : options.height ?? "36rem";
  root.append(host);
  let disposed=false, serial=0;
  let pending:AbortController|undefined;
  let observer:IntersectionObserver|undefined;
  let unsubscribe:(()=>void)|undefined;
  let current:ReturnType<typeof inspector>|undefined;
  const message=document.createElement("div");
  message.className="zpg-load";
  message.setAttribute("role","status");
  host.append(message);
  function status(text:string, retry=false) {
    if (current) return current.status(text,retry);
    message.textContent=text;
    if (retry) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent="Load viewer";
      button.onclick=()=>void load();
      message.append(button);
    }
  }
  function cancel() {
    ++serial;
    observer?.disconnect();
    pending?.abort();
    pending=undefined;
  }
  function accept(input:unknown, expected?:Revision) {
    let data:ProjectView;
    try { data=readView(input); } catch { return fail("Invalid data"); }
    if (expected && !sameRevision(data.revision,expected)) return fail("Revision mismatch");
    if (!current) {
      message.remove();
      current=inspector(host,options,()=>void load());
    }
    current.update(data);
  }
  // Parser and transport exceptions can include untrusted response bytes or URLs.
  function fail(reason:"Invalid data"|"Revision mismatch"|"Load failed") {
    status((current?"Stale snapshot · ":"Unavailable · ")+reason,!!options.src);
  }
  function update(data:unknown) {
    if (disposed) return;
    cancel();
    accept(data);
  }
  async function load(expected?:Revision) {
    if (disposed) return;
    if (options.src===undefined) return update(options.data);
    cancel();
    const ticket=serial;
    const controller=pending=new AbortController();
    status(current?"Stale snapshot · Loading…":"Loading…");
    try {
      const response=await fetch(options.src,{signal:controller.signal,cache:"no-store"});
      if (ticket!==serial) return;
      if (!response.ok) return fail("Load failed");
      const bytes=new Uint8Array(await response.arrayBuffer());
      if (ticket===serial) accept(bytes,expected);
    } catch {
      if (ticket===serial) fail("Load failed");
    } finally {
      if (ticket===serial) pending=undefined;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed=true;
    cancel();
    current?.dispose();
    current=undefined;
    host.remove();
    unsubscribe?.();
  }
  if (options.load==="manual") status("Ready",true);
  else if (options.load==="visible" && typeof IntersectionObserver!=="undefined") {
    observer=new IntersectionObserver(entries=>{
      if (!serial && entries.some(e=>e.isIntersecting)) void load();
    });
    observer.observe(host);
  } else void load();
  if (options.subscribe && options.src) {
    try {
      unsubscribe=options.subscribe(revision=>{
        if (serial && !disposed && revision && typeof revision.manifest==="string") void load({...revision});
      });
    } catch (error) { dispose(); throw error; }
  }
  return {update,dispose,load:()=>load()};
}

export function boot(root:HTMLElement, reference:HTMLElement, subscribe?:Options["subscribe"]) {
  const options=JSON.parse(reference.textContent ?? "") as Options;
  return mount(root,{height:"100dvh",...options,...(subscribe && {subscribe})});
}
