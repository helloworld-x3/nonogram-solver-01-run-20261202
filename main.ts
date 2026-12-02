// Nonogram solver: exact line analysis by finite-automaton dynamic
// programming, constraint propagation across rows and columns, probing
// (tentatively setting a cell, propagating, and keeping what both values
// agree on or what the surviving value forces), and depth-first search.
// Every limit is a work counter -- the number of line analyses performed --
// never the clock, so two runs on the same input write the same bytes.
//
// Input:  <input>/<id>/puzzle.txt -- "<width> <height>", then the row clues
//         (one line per row, top to bottom), then the column clues (one line
//         per column, left to right); an empty line's clue is written "0".
// Output: <output>/<id>/solution.txt -- one line per row, '#' for a filled
//         cell and '.' for an empty one.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (line) => (line.trim() === '0' ? [] : line.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Line automaton. For a clue, the states are the gap states G_j (j blocks
// fully placed, not in a run) and the run states R_{j,r} (inside block j
// with a current run of r filled cells). trans0/trans1 give the next state
// for an empty/filled cell, or -1 when the value cannot follow. Built once
// per clue and cached; the analysis itself reuses flat scratch tables.
// ---------------------------------------------------------------------------

const autoCache = new Map();

function automaton(blocks) {
  let auto = autoCache.get(blocks);
  if (auto !== undefined) return auto;
  const k = blocks.length;
  let size = k + 1;
  const runBase = [];
  for (let j = 0; j < k; j++) {
    runBase.push(size);
    size += blocks[j];
  }
  const trans0 = new Int32Array(size).fill(-1);
  const trans1 = new Int32Array(size).fill(-1);
  const accept = new Uint8Array(size);
  for (let j = 0; j <= k; j++) {
    trans0[j] = j; // a gap state absorbs empty cells
    if (j < k) trans1[j] = runBase[j] + 0; // first filled cell of block j (run length 1, offset below)
  }
  // Run states: index runBase[j] + (r - 1) for run length r = 1..blocks[j].
  for (let j = 0; j < k; j++) {
    for (let r = 1; r <= blocks[j]; r++) {
      const s = runBase[j] + (r - 1);
      if (r < blocks[j]) trans1[s] = s + 1;
      else trans0[s] = j + 1; // a completed block may be followed by a gap
    }
  }
  // Fix the gap->run transition to point at run length 1.
  for (let j = 0; j < k; j++) trans1[j] = runBase[j];
  accept[k] = 1;
  if (k > 0) accept[runBase[k - 1] + blocks[k - 1] - 1] = 1;
  auto = { size, trans0, trans1, accept };
  autoCache.set(blocks, auto);
  return auto;
}

// ---------------------------------------------------------------------------
// Exact analysis of one line: forward and backward reachable-state tables
// over the automaton give, for every cell, whether some consistent
// completion fills it and whether some consistent completion empties it.
// ---------------------------------------------------------------------------

let scratchF = new Uint8Array(0);
let scratchB = new Uint8Array(0);

function analyzeLine(auto, states, canFill, canEmpty) {
  const n = states.length;
  const S = auto.size;
  const need = (n + 1) * S;
  if (scratchF.length < need) {
    scratchF = new Uint8Array(need);
    scratchB = new Uint8Array(need);
  }
  const F = scratchF;
  const B = scratchB;
  F.fill(0, 0, need);
  B.fill(0, 0, need);
  const { trans0, trans1, accept } = auto;

  F[0] = 1; // start in G_0
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const next = (i + 1) * S;
    const v = states[i];
    for (let s = 0; s < S; s++) {
      if (F[base + s] === 0) continue;
      if (v !== EMPTY) {
        const t = trans1[s];
        if (t >= 0) F[next + t] = 1;
      }
      if (v !== FILLED) {
        const t = trans0[s];
        if (t >= 0) F[next + t] = 1;
      }
    }
  }
  for (let s = 0; s < S; s++) B[n * S + s] = accept[s];
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const next = (i + 1) * S;
    const v = states[i];
    for (let s = 0; s < S; s++) {
      let ok = 0;
      if (v !== EMPTY) {
        const t = trans1[s];
        if (t >= 0 && B[next + t] === 1) ok = 1;
      }
      if (ok === 0 && v !== FILLED) {
        const t = trans0[s];
        if (t >= 0 && B[next + t] === 1) ok = 1;
      }
      B[base + s] = ok;
    }
  }

  const result = { ok: B[0] === 1, canFill, canEmpty };
  if (!result.ok) return result;
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const next = (i + 1) * S;
    let f = 0;
    let e = 0;
    if (states[i] !== EMPTY) {
      for (let s = 0; s < S; s++) {
        if (F[base + s] === 1) {
          const t = trans1[s];
          if (t >= 0 && B[next + t] === 1) { f = 1; break; }
        }
      }
    }
    if (states[i] !== FILLED) {
      for (let s = 0; s < S; s++) {
        if (F[base + s] === 1) {
          const t = trans0[s];
          if (t >= 0 && B[next + t] === 1) { e = 1; break; }
        }
      }
    }
    canFill[i] = f;
    canEmpty[i] = e;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Propagation and the shared work budget. `work.used` counts line analyses
// across the whole run; `work.limit` is the current puzzle's ceiling.
// ---------------------------------------------------------------------------

const work = { used: 0, limit: 0 };

function propagate(puzzle, grid, seeds) {
  const { width, height, rows, cols } = puzzle;
  const maxN = Math.max(width, height);
  const lineStates = new Int8Array(maxN);
  const canFill = new Uint8Array(maxN);
  const canEmpty = new Uint8Array(maxN);
  const inQueue = new Uint8Array(height + width);
  const queue = [];
  const push = (line) => {
    if (inQueue[line] === 0) { queue.push(line); inQueue[line] = 1; }
  };
  for (const line of seeds) push(line);

  while (queue.length > 0) {
    if (work.used >= work.limit) return false;
    const line = queue.pop();
    inQueue[line] = 0;
    const isRow = line < height;
    const idx = isRow ? line : line - height;
    const n = isRow ? width : height;
    for (let i = 0; i < n; i++) lineStates[i] = isRow ? grid[idx * width + i] : grid[i * width + idx];
    work.used++;
    const analysis = analyzeLine(automaton(isRow ? rows[idx] : cols[idx]), lineStates.subarray(0, n), canFill, canEmpty);
    if (!analysis.ok) return false;
    for (let i = 0; i < n; i++) {
      if (lineStates[i] !== UNKNOWN) continue;
      const f = canFill[i] === 1;
      const e = canEmpty[i] === 1;
      if (!f && !e) return false;
      if (f === e) continue;
      grid[isRow ? idx * width + i : i * width + idx] = f ? FILLED : EMPTY;
      push(isRow ? height + i : i);
    }
  }
  return true;
}

function allLines(puzzle) {
  const lines = [];
  for (let i = 0; i < puzzle.height + puzzle.width; i++) lines.push(i);
  return lines;
}

function unknownsLeft(grid) {
  let count = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) count++;
  return count;
}

// ---------------------------------------------------------------------------
// Probing. A trial sets one unknown cell on a copy of the grid and
// propagates. If one value contradicts, the other is forced; if neither
// does, every cell both trials settled the same way is settled too. Passes
// repeat until a full pass settles nothing, the puzzle is solved, a
// contradiction surfaces, or the work slice runs out.
// ---------------------------------------------------------------------------

function trial(puzzle, grid, cell, value) {
  const g = grid.slice();
  g[cell] = value;
  const { width, height } = puzzle;
  const y = (cell / width) | 0;
  const x = cell % width;
  if (!propagate(puzzle, g, [y, height + x])) return { grid: g, status: 'contradiction' };
  return { grid: g, status: unknownsLeft(g) === 0 ? 'solved' : 'stuck' };
}

function probe(puzzle, grid, slice) {
  const deadline = work.used + slice;
  const { width, height } = puzzle;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.used >= deadline || work.used >= work.limit) return 'stuck';
      const a = trial(puzzle, grid, cell, FILLED);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      if (work.used >= deadline || work.used >= work.limit) return 'stuck';
      const b = trial(puzzle, grid, cell, EMPTY);
      if (work.used >= deadline || work.used >= work.limit) return 'stuck';
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        moved = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
      } else {
        const seeds = [];
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            seeds.push((i / width) | 0, height + (i % width));
            changed = true;
          }
        }
        if (changed) {
          if (!propagate(puzzle, grid, seeds)) return 'contradiction';
          if (unknownsLeft(grid) === 0) return 'solved';
          moved = true;
        }
      }
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Search: propagate, probe, then branch on the first unknown cell of the
// line with the fewest unknown cells. Probing is generous at the root and
// shallower below it; below the probing depths plain propagation guides
// the search, and the work budget bounds everything.
// ---------------------------------------------------------------------------

function branchCell(puzzle, grid) {
  const { width, height } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < height; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * width + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let x = 0; x < width; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < height; y++) {
      if (grid[y * width + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * width + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

function search(puzzle, grid, seeds, depth) {
  if (work.used >= work.limit) return null;
  if (!propagate(puzzle, grid, seeds)) return null;
  if (unknownsLeft(grid) === 0) return grid;
  if (depth === 0) {
    const status = probe(puzzle, grid, 120000);
    if (status === 'contradiction') return null;
    if (status === 'solved') return grid;
  } else if (depth <= 2) {
    const status = probe(puzzle, grid, 6000);
    if (status === 'contradiction') return null;
    if (status === 'solved') return grid;
  }
  if (work.used >= work.limit) return null;
  const cell = branchCell(puzzle, grid);
  if (cell === -1) return grid;
  const { width, height } = puzzle;
  const y = (cell / width) | 0;
  const x = cell % width;
  for (const value of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[cell] = value;
    const solved = search(puzzle, next, [y, height + x], depth + 1);
    if (solved !== null) return solved;
    if (work.used >= work.limit) return null;
  }
  return null;
}

function solvePuzzle(puzzle) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const solved = search(puzzle, grid, allLines(puzzle), 0);
  if (solved !== null) return solved;
  // Budget exhausted: still answer in format with the propagated partial
  // grid, unknown cells left empty.
  const partial = new Int8Array(puzzle.width * puzzle.height);
  const savedLimit = work.limit;
  work.limit = work.used + 100000; // the fallback always gets room to run
  propagate(puzzle, partial, allLines(puzzle));
  work.limit = savedLimit;
  return partial;
}

// ---------------------------------------------------------------------------
// Entry point. One work budget is shared by the whole set, in id order:
// each puzzle may spend up to its own cap of line analyses, and the set as
// a whole up to a global cap, so no single hard puzzle can starve the rest.
// ---------------------------------------------------------------------------

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(INPUT).sort();
let globalLeft = 1100000;
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const area = puzzle.width * puzzle.height;
  // Small and medium puzzles get generous caps (they solve far below
  // them); the largest, loosest puzzles get a bounded slice each, so the
  // whole set stays well inside the shared wall budget on a slower host.
  const ownCap = area <= 800 ? 120000 : area <= 2100 ? 260000 : 80000;
  const before = work.used;
  work.limit = before + Math.max(Math.min(ownCap, globalLeft), 0);
  const grid = solvePuzzle(puzzle);
  globalLeft -= work.used - before;
  const lines = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), lines.join('\n') + '\n');
}
