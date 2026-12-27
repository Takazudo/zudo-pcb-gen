import { clientScript } from "@takazudo/zfb";

// Nonvisual test host only. The application owns its own pages and commands.
export default function Probe() {
  return (
    <html lang="en">
      <head><title>Runtime test</title></head>
      <body>
        <div id="probe" hidden />
        <script type="module" src={clientScript("probe")} />
      </body>
    </html>
  );
}
