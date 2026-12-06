# Rubik's Cube Solver v2

Two-phase IDA* solver for make.fun's `rubiks-cube-solver-01` bounty,
written from scratch for this entry. No code is copied from any existing
solver: the cube geometry is derived here from a 3D facelet model, the move
and pruning tables are generated at runtime, and the search is an
iterative-deepening two-phase search of my own design.

## How it works

- **Pass A** secures a first solution (at most 22 moves) for every cube,
  identity orientation only.
- **Pass B** improves with a fair share of the node budget per cube, split
  evenly over 6 search variants: the cube as-is, the cube rotated onto the
  F and R axes, the inverse cube, and the inverse of each rotated cube.
  A variant only replaces the current best when it is strictly shorter.
- The budget is **575,000,000 counted nodes** (~28-30 s here, ~45 s worst
  case on a 1.5x slower grader — a 13-15 s cushion under the 60 s wall).
  The budget is counted nodes, never the clock, so two executions write
  identical bytes. Nothing here reads the wall clock, the environment as a
  source of variation, or any file outside `/input`, `/output`, `/tmp`.

## What was measured, and what was discarded

- 6 variants beat 3 variants and identity-only on **every** set tried
  (practice + 4 fresh sets): practice 711,462 at 575M nodes, 5-set average
  741,130 (v1: 663,744 / 676,472).
- A twist x flip pruning table costs +36% wall per node for no measured
  gain — discarded. Combined transition tables are 2.3x slower than the
  separate lookups (the small tables are cache-resident, the combined ones
  are not) — discarded. Rounds with small capped attempts that restart the
  same total score worse (636,474 vs 663,744) — discarded. Value/distance
  share weighting changes nothing at this budget — equal shares kept.

## Results — grade-local (practice set)

| | this entry (v2) | v1 | house baseline |
|---|---|---|---|
| score | **711,462** | 663,744 | 585,405 |
| lengths | 19, 20, 19, 19, 19, 19, 20, 18, 20, 16 (mean 18.9) | 20, 20, 20, 21, 19, 20, 21, 18, 19, 20 (mean 19.8) | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 (mean 21.7) |
| per-cube points | 767, 592, 699, 634, 767, 634, 712, 756, 650, 903 | 712, 592, 650, 556, 767, 592, 664, 756, 699, 650 | 623, 524, 572, 524, 712, 524, 623, 572, 572, 608 |

- `grade-local --driver process`: status finished, valid, passed 1,
  answered 10/10. Wall 29.1 s / 27.9 s for the two executions (budget 60 s).
- Fresh sets (kit generator, new seeds): 775,371 / 726,309 / 744,444 /
  748,064 — every set improves on v1, none regresses.
- Determinism: two direct runs byte-identical (`diff -r` clean); grade-local
  runs the entry twice and compares — valid.
- Size: ~32 kB counted (limit 1 MiB).
- `check --worktree`: transcript gate does not bind this competition.
