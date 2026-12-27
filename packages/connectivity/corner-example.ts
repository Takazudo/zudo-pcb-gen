// The segment ends inside the rounded corner but outside the chamfer.
export const cornerExample = (chamfer:boolean) => `(kicad_pcb (version 20240108) (generator probe)
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "") (net 1 "CHECK")
  (gr_rect (start 1 1) (end 19 19) (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts"))
  (footprint "Test:A" (layer "F.Cu") (at 10 10)
    (property "Reference" "J1" (at 0 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.1))))
    (pad "1" smd roundrect (at 0 0) (size 4 4) (layers "F.Cu") (roundrect_rratio 0.05)
      ${chamfer?"(chamfer_ratio 0.45) (chamfer top_left)":""} (net 1 "CHECK")))
  (footprint "Test:B" (layer "F.Cu") (at 5 8.3)
    (property "Reference" "J2" (at 0 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.1))))
    (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "CHECK")))
  (segment (start 5 8.3) (end 8.3 8.3) (width 0.2) (layer "F.Cu") (net 1)))`;
