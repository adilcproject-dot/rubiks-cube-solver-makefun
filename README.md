# Rubik's Cube solver — make.fun bounty entry

A from-scratch two-phase (Kociemba-style) solver for make.fun's
"Build the best Rubik's Cube solver, 6 December 2026" bounty
(`rubiks-cube-solver-01-run-20261206`).

## Approach

- **Cube model derived from 3D geometry**: each facelet has a 3D position
  and outward normal read off the cube net; a face turn is a -90° rotation
  about the face's outward normal. The six basic quarter turns are derived
  by applying those facelet permutations to a solved cube — no move table
  is copied from any existing solver.
- **Two-phase search (own implementation)**: phase 1 reaches the subgroup
  `<U, D, R2, F2, L2, B2>` (flip + twist + slice coordinates, BFS pruning
  tables generated at runtime); phase 2 finishes inside the subgroup
  (corner/edge permutation + slice permutation + parity coordinates).
  Iterative deepening over total length, so the search keeps improving a
  solution while its node budget lasts.
- **Deterministic by construction**: the search is budgeted by counted
  nodes, never by the clock, so two executions write identical bytes.
  Tables are generated at runtime; the repository ships only source.

## Files

- `main.ts` — the whole entry: solver + I/O (`/input/<id>/cube.txt` →
  `/output/<id>/solution.txt`). Node 22 runs `node main.ts`.

## Results (local grade, practice set)

- Score **663,744** (house baseline two-phase 1.0.0: 585,405)
- Solution lengths 20, 20, 20, 21, 19, 20, 21, 18, 19, 20 (mean 19.8)
- Wall 16.0 s / 16.8 s for the two executions (budget 60 s)
- Size 25,159 bytes (limit 1 MiB), 10/10 instances answered

Grade locally with the kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
