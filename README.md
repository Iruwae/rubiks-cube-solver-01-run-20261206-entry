# Rubiks Cube Solver v9

Kociemba two-phase Rubik's Cube solver for make.fun's
`rubiks-cube-solver-01-run-20261206` (6 December 2026 run).

- Coordinate move/pruning tables built at startup, iterative-deepening
  two-phase search (phase-1 depths ascending, phase-2 IDA* with a depth-7
  tail map, phase-2 result cache, children ordered by lower bound),
  6 axis views (3 axes x {normal, inverse}), view ordering by phase-1
  lower bound, leftover-node re-spend on the longest solutions.
- Post-shortening: same-face merge + commute-opposite merge, plus a
  4-6 move window optimizer against a shortest-effect table.
- Budgets are NODE COUNTS only (deterministic, no clock anywhere).
- v9 calibration (practice + fresh sets J/K/L): 2M nodes/cube — practice
  716,323, fresh mean 756,229, local wall ~14-15 s (the 60 s grader wall
  on a 2.2-2.85x slower machine is the binding constraint).

Entry for the make.fun bounty "Build the best Rubik's Cube solver,
6 December 2026" — https://make.fun/bounty/rubiks-cube-solver-01-run-20261206
