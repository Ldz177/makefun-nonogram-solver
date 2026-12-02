[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Ldz177/makefun-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Ldz177/makefun-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram solver — make.fun bounty entry

Build the best nonogram solver, 2 December 2026.
Bounty: https://make.fun/bounty/nonogram-solver-01-run-20261202

## Result

| | |
|---|---|
| Practice-set score (official kit scorer, `grade-local`) | **600,000** / 1,000,000 |
| House baseline line-guess 1.0.0 (practice) | 200,000 / 1,000,000 |
| Instances answered | 10 / 10 (all valid; 6 solved, every clue satisfied) |
| Practice per-instance | i001–i006 solved (1,000 pts each); i007–i010 unsolved (0 pts) |
| Fresh random sets (kit generator, 3 seeds) | 500,000 / 600,000 / 600,000 |
| Runtime on the practice set | ~7 s (limit 60 s, 1 CPU) |
| Determinism | two runs write byte-identical outputs (`diff -r` clean) |
| Submission size | 28,987 bytes (limit 1 MiB) |

The four 60–70 puzzles are the hard core of this set: after line solving
each of their lines still has over 100,000 consistent placements, single-cell
probing forces almost nothing, and the reference solver in the kit cannot
solve them either within 2,000,000 line solves. This entry solves every
puzzle up to 50 a side and beats the house baseline by 3×.

## How it works

Single file, `main.ts`, Node 22, standard library only, written from scratch:

1. **Exact line solving** — for each row/column, a forward/backward dynamic
   program over block placements computes, for every cell, whether it can be
   filled and whether it can be empty in any placement consistent with the
   known cells. Cells forced one way are set; a line with no consistent
   placement is a contradiction. (Verified against the kit's line solver on
   3,000 random lines and on the whole practice set: identical fixed points.)
2. **Propagation to a fixed point** — dirty-row/dirty-column queues re-solve
   only the lines a newly set cell can affect, until nothing moves. Fully
   known lines are checked against their clue.
3. **Full probing at the root** (small and medium puzzles) — every unknown
   cell tried both ways with incremental propagation; a contradicting value
   forces the other, and cells both trials agree on are forced too. This is
   what cracks the 40–50 puzzles, where line solving alone leaves ~1,900
   cells unknown.
4. **Search** — when propagation and probing stall, depth-first search
   branches on the placements of the most constrained line (fewest unknown
   cells, then fewest consistent placements), with single-cell probing at
   each node. Big puzzles get a small work budget on purpose: they fail fast
   instead of eating the set's time.
5. **Deterministic budget** — search is cut off by a counted work budget
   (line solves per puzzle, scaled by size), never by the wall clock, so two
   runs always write the same bytes. An unsolved puzzle still gets a valid
   grid (unknown cells written as `.`) instead of no answer.

## Usage

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/puzzle.txt` for every instance id, writes
`<output>/<id>/solution.txt` (`#` filled, `.` empty, one row per line).

## Verification

- Practice set (`practice/input/i001`–`i010`) scored with the kit's
  `program/scorer/score.ts`: 1,000 points on i001–i006, 0 on i007–i010.
- Determinism: the full practice run twice, `diff -r` shows no difference.
- Fresh sets drawn with the kit's own generator (`program/generator/draw.ts`,
  three different seeds): 500,000 / 600,000 / 600,000, all 10 instances
  answered in format every time, ~6–9 s a set.
- The house baseline line-guess 1.0.0 scores 200,000 on the same practice
  set (it solves i001 and i003 only).

## License

MIT — see `LICENSE`.
