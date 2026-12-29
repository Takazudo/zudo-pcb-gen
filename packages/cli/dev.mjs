import { randomInt } from "node:crypto";
import { lstatSync, realpathSync, watch } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { boot, viewerFiles } from "./build.mjs";
import { capture, inspect } from "./project.mjs";

// V's subscriber owns fetch cancellation, exact revision checks and UI state.
// A new epoch replaces even a stale mount before requesting the new product.
const live = `
const events = new EventSource("./events");
const root = document.getElementById("viewer");
let handle, epoch, refresh;
root.textContent = "Connecting…";
events.onmessage = event => {
  const revision = JSON.parse(event.data);
  if (revision.epoch !== epoch) {
    handle?.dispose();
    root.replaceChildren();
    epoch = revision.epoch;
    handle = boot(root, document.getElementById("zpg-boot"), notify => {
      refresh = notify;
      return () => { refresh = undefined; };
    });
  }
  refresh(revision);
};
events.onerror = () => {
  if (handle) handle.update(null);
  else root.textContent = "Unavailable · Reconnecting…";
};
`;

function watchInputs(root, paths, invalidate) {
  const dirs = new Map(), watchers = [];
  for (const file of paths.values()) {
    let dir = root.root;
    for (const name of file.split("/")) {
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir).add(name);
      dir = join(dir, name);
    }
  }
  for (const [dir, names] of dirs) {
    try {
      root.checkRoot();
      if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) continue;
      const watcher = watch(dir, (_, name) => { if (!name || names.has(name)) invalidate(); });
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch {
      // Missing or replaced parents and dropped events are covered by polling.
    }
  }
  return () => watchers.forEach(w => w.close());
}

export async function serve(root, port, signal) {
  const files = viewerFiles();
  const routes = new Map([
    ["/", ["text/html", files["index.html"].replace(boot, () => live)]],
    ["/mount.js", ["text/javascript", files["mount.js"]]],
    ["/viewer.css", ["text/css", files["viewer.css"]]],
  ]);
  const clients = new Set();
  let current, product, timer, running = false, dirty = false;
  let sequence = 0, epoch = randomInt(2 ** 46), stopWatching = () => {};
  function invalidate() {
    if (signal.aborted) return;
    sequence++;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(reload, 75);
  }
  async function reload() {
    if (running || signal.aborted) return;
    running = true;
    dirty = false;
    try {
      const input = capture(root);
      stopWatching();
      stopWatching = watchInputs(root, input.paths, invalidate);
      const project = input.product ?? product ?? "unavailable";
      const ticket = { project, epoch: product === project ? epoch : epoch + 1, sequence };
      const { view } = await inspect(input, ticket);
      if (signal.aborted || dirty) return;
      if (capture(root).fingerprint !== input.fingerprint) return invalidate();
      product = project;
      epoch = ticket.epoch;
      const revision = view?.revision ?? { ...ticket, manifest: input.fingerprint };
      current = {
        fingerprint: input.fingerprint, body: view ? JSON.stringify(view) : null,
        event: "data: " + JSON.stringify(revision) + "\n\n",
      };
      for (const client of clients) if (!client.write(current.event)) client.destroy();
    } finally {
      running = false;
      if (dirty) invalidate();
    }
  }
  await reload();
  if (signal.aborted) return stopWatching();
  const poll = setInterval(() => {
    if (!running && !dirty && capture(root).fingerprint !== current?.fingerprint) invalidate();
  }, 1000);
  const server = createServer((req, res) => {
    const host = "127.0.0.1:" + server.address().port;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.method !== "GET" || req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== "http://" + host)) return res.writeHead(403).end();
    if (req.url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("retry: 750\n\n");
      if (current) res.write(current.event);
      clients.add(res);
      res.on("close", () => clients.delete(res));
      return;
    }
    if (req.url === "/view.json") {
      res.writeHead(current?.body ? 200 : 422, { "Content-Type": "application/json" });
      return res.end(current?.body ?? '{"error":"project.invalid"}');
    }
    const route = routes.get(req.url);
    if (!route) return res.writeHead(404).end();
    res.setHeader("Content-Type", route[0] + ";charset=utf-8");
    res.end(route[1]);
  });
  function stop() {
    clearInterval(poll);
    clearTimeout(timer);
    stopWatching();
    server.close();
    server.closeAllConnections();
  }
  signal.addEventListener("abort", stop, { once: true });
  server.on("error", () => { stop(); console.error("Cannot start loopback server"); process.exitCode = 1; });
  server.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port + "/"));
}
