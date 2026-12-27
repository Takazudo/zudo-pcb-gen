// Synthetic breakout illustration, authored directly in display coordinates.
export const example = JSON.stringify({
  version: 1, title: "Beacon · LED interface",
  nets: [
    ["supply", "+3V3", "F.Cu", 66, 66, 66],
    ["enable", "ENABLE", "B.Cu", 148, 148, 162],
    ["pulse", "PULSE", "F.Cu", 230, 246, 254],
    ["return", "GND", "B.Cu", 338, 338, 338],
  ].map(([id, name, layer, y, middle, end], i) => ({
    id, name, layer, pins: [
      {label: "J1." + (i+1), x: 96, y},
      {label: "TP" + (i+1), x: 320, y: middle},
      {label: "J2." + (i+1), x: 544, y: end},
    ],
  })),
});
