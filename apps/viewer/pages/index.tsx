import { clientScript } from "@takazudo/zfb";
export default function Viewer() {
  return <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1" />
      <title>Zudo PCB · Inspector</title>
    </head>
    <body>
      <div id="viewer" />
      <script type="module" src={clientScript("viewer")} />
    </body>
  </html>;
}
