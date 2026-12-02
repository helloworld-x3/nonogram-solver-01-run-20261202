# Nonogram Solver

A nonogram (paint-by-numbers) solver written for the make.fun bounty
[Build the best nonogram solver](https://make.fun/bounty/nonogram-solver-01-run-20261202).

![Competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)
![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/helloworld-x3/nonogram-solver-01-run-20261202/rank.svg)
![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/helloworld-x3/nonogram-solver-01-run-20261202/reward.svg)

## How it works

`main.ts` (Node 22, no dependencies) reads every instance in the input
directory (`<id>/puzzle.txt`) and writes `<id>/solution.txt` — one line per
row, `#` for a filled cell and `.` for an empty one.

The solver combines three exact techniques:

1. **Line analysis by automaton DP.** Each row and column clue becomes a
   small finite automaton (gap states and run states). Forward and backward
   reachable-state tables over the automaton decide, for every cell,
   whether some consistent completion of the line fills it and whether
   some consistent completion empties it.
2. **Propagation.** Rows and columns are analysed to a fixed point,
   fixing every cell that all completions agree on.
3. **Probing and search.** Unknown cells are tentatively set both ways
   and propagated: a value that contradicts is ruled out, and cells both
   trials agree on are kept. Depth-first search with propagation and
   probing branches on the first unknown cell of the line with the
   fewest unknowns left.

All limits are deterministic work counters (line analyses), never the
clock, so two runs on the same input produce byte-identical output.
A shared budget across the set gives small and medium puzzles generous
room while bounding the time spent on the largest, loosest ones.

## Local run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.
