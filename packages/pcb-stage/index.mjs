// Build one static document per embed configuration alongside V's assets.
// Only trusted build code chooses URLs and interaction policy.
export function stagePage(options) {
  const config = JSON.stringify({ height: "100dvh", theme: "auto", load: "visible", ...options })
    .replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PCB inspection</title>
<base target="_blank">
<link rel="stylesheet" href="./viewer.css">
</head><body style="margin:0">
<div id="viewer"></div>
<script type="application/json" id="options">${config}</script>
<script type="module">
import { boot } from "./mount.js";
const root = document.getElementById("viewer");
try {
  root.viewer = boot(root, document.getElementById("options"));
  window.addEventListener("pagehide", event => {
    if (!event.persisted) root.viewer.dispose();
  });
} catch {
  root.textContent = "Unavailable · Invalid viewer configuration";
}
</script>
</body></html>`;
}
