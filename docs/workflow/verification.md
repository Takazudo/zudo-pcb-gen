# What the checks establish

The guide build regenerates both projects, re-imports eight files per
project and compares each assigned pad with a hand-written terminal list.
It checks one pad group per net and tests loss and recovery of a path.
Expect `board.unverified` and `kicad.projection`. These are software checks.

## Previously integrated evidence

- [Copper inspection](https://github.com/Takazudo/zudo-pcb-gen/issues/11)
  passed independent geometry and UI comparisons at `594e214`.
- [3D inspection](https://github.com/Takazudo/zudo-pcb-gen/issues/13)
  passed independent comparisons including both browser routes at `1bdc4de`.
  The bodies and finishes remain illustrative.
- [Board generation](https://github.com/Takazudo/zudo-pcb-gen/issues/3)
  passed five synthetic KiCad 10.0.6 cases including expected failures
  for a missing via and a mismatched board value. Integrated at `ec64e94`.

These results belong to their recorded revisions. Native ERC, DRC, refill,
desktop and physical checks are **NOT RUN** by this guide. No manufacturing
approval follows from any example.
