# Does the tap still connect?

1. In Copper, press **/** and search for **TP3.1**. Select **/OUT**.
   Check for three pads, two vias and one connected pad group.
2. Set **From pad** to **R1.2** and **To pad** to **TP3.1**. Make sure
   **Highlight path** is active. Use **Isolate** to reduce clutter.
   The route crosses the rear layer. Its track estimate counts entire
   segments and excludes pours and via barrels.
3. Choose a via under **Cut target** and select **Simulate cut**.
   The name stays **/OUT**. Expect two pad groups and no path to the tap.
   R1.2 and R2.1 still touch through the front tracks. **Restore via**
   brings back the path. Simulation never writes the board.
4. Open `parallel/parallel.kicad_pcb`. **/SIGNAL** joins C4.1 and R8.2
   on the front. There is no via to remove. Compare **/RETURN**.

Use arrows to pan, plus and minus to zoom and **0** to fit. Right-click
a conductor or use **Shift+F10** on the drawing for contextual actions.
Escape closes the menu before the inspector. Layer visibility changes
what you see. Electrical groups depend on contact across shared layers.
Stored pours may be stale. Incomplete geometry, tiny gaps, other nets
and clearance need separate checks.

## Compare the other views

Press **3**, then **Open PCB** again. Try the checked-in
`packages/scene/fixtures/prism.kicad_pcb`, highlight **Lamp**, drag to
orbit and Shift-drag to pan. Amber boxes stand in for missing bodies.
The canvas approximates outer surfaces and straight outlines. It cannot
verify collisions. If drawing is unavailable, use the copper inspector
and diagnostics instead.

Press **1** for the demo board. Press **/**, type **TP3** and press
**Enter** to select **PULSE**. Press **Escape** once to clear the search
and return focus to the drawing. Now press **2** for the logical pin strip.
**PULSE** stays selected. Without Escape, the search field reads **TP32**.
Matching names across the drawing, Copper and 3D do not establish shared
identity. Reopen the intended file in each PCB view.
