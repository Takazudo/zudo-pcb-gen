import { sameRevision, type Revision } from "../contracts/index.ts";
import type { InspectionView } from "../project/inspection-types.ts";
import { readPortable } from "../project/portable.ts";
import { inspection } from "./inspection.ts";
import { readView } from "../project/validate.ts";
import type { View as ProjectView } from "../project/view.ts";
import { inspector, type View } from "./inspector.ts";

export type Options = {
  data?: ProjectView | InspectionView;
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
  expected?: Revision;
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
  // A subscription announces a required source revision, including retries.
  // Explicit update() supplies its own snapshot and does not read that source.
  let required:Revision|undefined;
  let openedInspection=false;
  const pin=options.expected && {...options.expected};
  let pending:AbortController|undefined;
  let observer:IntersectionObserver|undefined;
  let unsubscribe:(()=>void)|undefined;
  let current:ReturnType<typeof inspector>|ReturnType<typeof inspection>|undefined;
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
  async function accept(input:unknown, expected?:Revision) {
    const ticket=serial;
    let data:ProjectView|InspectionView;
    try {
      // Preserve synchronous legacy object updates. The portable reader
      // checks View 3 content asynchronously, including offline data.
      if (input && typeof input==="object" && !(input instanceof Uint8Array) &&
          Object.getOwnPropertyDescriptor(input,"version")?.value!==3) data=readView(input);
      else {
        status(current?"Stale snapshot · Loading…":"Loading…");
        data=await readPortable(input);
      }
    } catch {
      if (ticket===serial) fail("Invalid data");
      return;
    }
    if (ticket!==serial) return;
    const initial=data.version===3 && !openedInspection && !expected ? options.fullscreen?.revision : undefined;
    if ((pin && !sameRevision(data.revision,pin)) || (expected && !sameRevision(data.revision,expected)) ||
        (initial && !sameRevision(data.revision,initial))) return fail("Revision mismatch");
    message.remove();
    if (data.version===3) {
      current?.dispose();
      const settings={...options};
      // An ID can be reused by a different object in a replacement snapshot.
      if (openedInspection) delete settings.selected;
      current=inspection(host,settings,data,()=>void load());
      openedInspection=true;
    } else {
      if (current && "update" in current) current.update(data);
      else {
        current?.dispose();
        const legacy=inspector(host,options,()=>void load());
        current=legacy;
        legacy.update(data);
      }
    }
  }
  // Parser and transport exceptions can include untrusted response bytes or URLs.
  function fail(reason:"Invalid data"|"Revision mismatch"|"Load failed") {
    status((current?"Stale snapshot · ":"Unavailable · ")+reason,!!options.src);
  }
  function update(data:unknown) {
    if (disposed) return;
    cancel();
    return accept(data);
  }
  async function load() {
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
      if (ticket===serial) await accept(bytes,required);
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
        if (serial && !disposed && revision && typeof revision.manifest==="string") {
          required={...revision};
          void load();
        }
      });
    } catch (error) { dispose(); throw error; }
  }
  return {update,dispose,load:()=>load()};
}

export function boot(root:HTMLElement, reference:HTMLElement, subscribe?:Options["subscribe"]) {
  const options=JSON.parse(reference.textContent ?? "") as Options;
  return mount(root,{height:"100dvh",...options,...(subscribe && {subscribe})});
}
