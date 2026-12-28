# Trace a signal from JSON to copper

A divider routes its midpoint to a test pad on the other side of two vias.
Can the pad lose contact while the net name stays the same? Build the
divider and a parallel RC control from the PCB Gen checkout on Node 24.22.3.

```sh
npm ci --ignore-scripts
node docs/workflow/examples.mjs
node apps/viewer/build.mjs
python3 -m http.server 3000 --bind 127.0.0.1 --directory apps/viewer/dist
```

The example prints five nets and a fresh output directory. Keep the eight
files per project together, including the local footprint folder. Open
http://localhost:3000/ or http://localhost:3000/offline.html in a browser.
The root npm build tests a different host.

Press **C**, choose **Open PCB** and select `divider/divider.kicad_pcb`
from the output. Find **/OUT**. Follow the copper exercise under Research,
then compare the five rows under Verification. For the source change
exercise, open **Give an agent a bounded change** under Project.

These fixtures teach inspection. The resistor and capacitor names describe
logical examples. There are no selected commercial parts in the catalog.
