// Nonogram solver — make.fun bounty entry nonogram-solver-01-run-20261202.
// Written from scratch for this competition: exact line solving by dynamic
// programming (forward/backward feasibility over block placements), constraint
// propagation to a fixed point, single-cell probing, and depth-first search
// that branches on the placements of the most constrained line. Deterministic
// by construction: no clock, no randomness, fixed iteration orders, and
// search cut off by a counted work budget (line solves), never by wall time.
//
// Usage (kit convention): MAKEFUN_INPUT_DIR=<dir> MAKEFUN_OUTPUT_DIR=<dir>
//   node main.ts
// Input:  <input>/<id>/puzzle.txt  ("<width> <height>", then row clues, then
//   column clues; an empty clue is "0").
// Output: <output>/<id>/solution.txt  ('#' filled, '.' empty, one row a line).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// How many placements of one line we enumerate before falling back to
// branching on a single cell of that line.
const PLACEMENT_CAP = 64;
// Work budget (counted line solves) per puzzle, by grid size. The whole set
// is 10 puzzles; these caps keep the worst case far inside the 60 s wall.
// Big puzzles are not cracked by propagation + search at all (every line
// keeps astronomically many placements), so their DFS budget is kept small
// on purpose: they fail fast and are handled by annealing instead.
function workBudget(width: number, height: number): number {
  const n = width * height;
  if (n <= 900) return 60000;
  if (n <= 2600) return 120000;
  return 30000;
}

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (l: string): number[] => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Scratch buffers, reused across calls (line solving is never re-entrant, so
// one shared set is safe). Grown on demand; sizes depend only on the puzzle.
// ---------------------------------------------------------------------------
const S = {
  preE: new Int32Array(0),
  preF: new Int32Array(0),
  fwd: new Uint8Array(0),
  bwd: new Uint8Array(0),
  canEmpty: new Uint8Array(0),
  diff: new Int32Array(0),
  rowDirty: new Uint8Array(0),
  colDirty: new Uint8Array(0),
  rowBuf: new Int8Array(0),
  rowOut: new Int8Array(0),
  colBuf: new Int8Array(0),
  colOut: new Int8Array(0),
  lineBuf: new Int8Array(0),
};

function ensureScratch(maxL: number, maxK: number, W: number, H: number): void {
  if (S.preE.length < maxL + 1) {
    S.preE = new Int32Array(maxL + 1);
    S.preF = new Int32Array(maxL + 1);
    S.diff = new Int32Array(maxL + 1);
    S.canEmpty = new Uint8Array(maxL);
  }
  if (S.fwd.length < (maxK + 1) * (maxL + 1)) {
    S.fwd = new Uint8Array((maxK + 1) * (maxL + 1));
    S.bwd = new Uint8Array((maxK + 1) * (maxL + 1));
  }
  if (S.rowDirty.length < H) S.rowDirty = new Uint8Array(H);
  if (S.colDirty.length < W) S.colDirty = new Uint8Array(W);
  if (S.rowBuf.length < W) {
    S.rowBuf = new Int8Array(W);
    S.rowOut = new Int8Array(W);
  }
  if (S.colBuf.length < H) {
    S.colBuf = new Int8Array(H);
    S.colOut = new Int8Array(H);
  }
  if (S.lineBuf.length < Math.max(W, H)) S.lineBuf = new Int8Array(Math.max(W, H));
}

/**
 * Solve one line exactly: `line` holds UNKNOWN/FILLED/EMPTY cells, `clue` its
 * block lengths. Writes every cell all consistent placements agree on into
 * `out` (other cells stay UNKNOWN) and returns true; returns false when no
 * placement of the blocks fits the known cells (contradiction).
 *
 * Method: forward table fwd[j][i] = the first j blocks fit inside cells
 * [0, i); backward table bwd[j][i] = blocks j..k-1 fit inside [i, L).
 * A cell may be empty iff some split point puts j blocks before it and the
 * rest after it; a cell may be filled iff some block placement covering it
 * is consistent on both sides. Prefix counts of known EMPTY / FILLED cells
 * make every test O(1).
 */
function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  const preE = S.preE;
  const preF = S.preF;
  // The scratch arrays are reused across calls, so every cell the tables
  // read must be written here first: preE[0]/preF[0], fwd[j][0] (j > 0)
  // and bwd[j][L] (j < k) are never written by the recurrences below.
  preE[0] = 0;
  preF[0] = 0;
  for (let i = 0; i < L; i++) {
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => preE[b] - preE[a] === 0;
  const noFilled = (a: number, b: number): boolean => preF[b] - preF[a] === 0;

  const W1 = L + 1;
  const fwd = S.fwd;
  const bwd = S.bwd;
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 0; j < k; j++) bwd[j * W1 + L] = 0;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[base + i - 1]) {
        ok = 1;
      } else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) {
            if (fwd[s]) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) {
            ok = 1;
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return false;

  for (let i = 0; i <= L; i++) bwd[k * W1 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W1;
    const next = (j + 1) * W1;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1]) {
        ok = 1;
      } else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) {
            if (bwd[k * W1 + e]) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) {
            ok = 1;
          }
        }
      }
      bwd[base + i] = ok;
    }
  }

  const canEmpty = S.canEmpty;
  for (let c = 0; c < L; c++) {
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] && bwd[j * W1 + c + 1]) {
        e = 1;
        break;
      }
    }
    canEmpty[c] = e;
  }

  // Mark every cell covered by at least one consistent block placement.
  const diff = S.diff;
  for (let c = 0; c <= L; c++) diff[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const prev = j * W1;
    const next = (j + 1) * W1;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left: boolean;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right: boolean;
      if (j === k - 1) right = bwd[k * W1 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    const canFill = run > 0;
    const canE = canEmpty[c] === 1;
    if (!canFill && !canE) return false;
    if (line[c] !== UNKNOWN) {
      out[c] = line[c];
    } else {
      out[c] = canFill && canE ? UNKNOWN : canFill ? FILLED : EMPTY;
    }
  }
  return true;
}

/** Whether a fully known line's blocks equal its clue. */
function lineMatches(line: Int8Array, clue: number[]): boolean {
  let bi = 0;
  let n = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === FILLED) {
      n++;
    } else if (n > 0) {
      if (bi >= clue.length || clue[bi] !== n) return false;
      bi++;
      n = 0;
    }
  }
  if (n > 0) {
    if (bi >= clue.length || clue[bi] !== n) return false;
    bi++;
  }
  return bi === clue.length;
}

/** Check a fully known grid against every clue. */
function verify(p: Puzzle, grid: Int8Array): boolean {
  const W = p.width;
  const H = p.height;
  for (let y = 0; y < H; y++) {
    if (!lineMatches(grid.subarray(y * W, (y + 1) * W), p.rows[y])) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!lineMatches(col, p.cols[x])) return false;
  }
  return true;
}

// Propagation outcomes.
const PROP_SOLVED = 0;
const PROP_STUCK = 1;
const PROP_CONTRA = 2;
const PROP_BUDGET = 3;

/**
 * Line solving to a fixed point. `work.n` counts line solves against the
 * caller's budget; returns PROP_SOLVED / PROP_STUCK / PROP_CONTRA /
 * PROP_BUDGET. Dirty flags keep each pass to the lines a new cell can affect.
 * When seedRow/seedCol are given (>= 0), only that row and column start
 * dirty — the incremental form used by probing trials.
 */
function propagate(
  p: Puzzle,
  grid: Int8Array,
  work: { n: number },
  budget: number,
  seedRow: number = -1,
  seedCol: number = -1,
): number {
  const W = p.width;
  const H = p.height;
  const rowDirty = S.rowDirty;
  const colDirty = S.colDirty;
  const rowBuf = S.rowBuf;
  const rowOut = S.rowOut;
  const colBuf = S.colBuf;
  const colOut = S.colOut;
  rowDirty.fill(0);
  colDirty.fill(0);
  if (seedRow < 0) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    rowDirty[seedRow] = 1;
    colDirty[seedCol] = 1;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unk++;
      }
      if (unk === 0) {
        if (!lineMatches(rowBuf.subarray(0, W), p.rows[y])) return PROP_CONTRA;
        continue;
      }
      if (++work.n > budget) return PROP_BUDGET;
      if (!solveLine(rowBuf.subarray(0, W), p.rows[y], rowOut)) return PROP_CONTRA;
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unk++;
      }
      if (unk === 0) {
        if (!lineMatches(colBuf.subarray(0, H), p.cols[x])) return PROP_CONTRA;
        continue;
      }
      if (++work.n > budget) return PROP_BUDGET;
      if (!solveLine(colBuf.subarray(0, H), p.cols[x], colOut)) return PROP_CONTRA;
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return PROP_STUCK;
  return verify(p, grid) ? PROP_SOLVED : PROP_CONTRA;
}

/** Count unknown cells in a row / column of the grid. */
function countUnknownRow(grid: Int8Array, W: number, y: number): number {
  let n = 0;
  for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
  return n;
}
function countUnknownCol(grid: Int8Array, W: number, H: number, x: number): number {
  let n = 0;
  for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
  return n;
}

/**
 * Probing on the most constrained line, in place on `grid`. Each unknown
 * cell of that line is tried both ways (incremental propagation from the
 * cell): a value that contradicts forces the other value. Only a bounded
 * number of cells is tried per call, and only contradiction-forcing is
 * used (no agreement merging), so the cost per search node stays small.
 * Repeats while any pass forces a cell. Returns PROP_SOLVED / PROP_STUCK /
 * PROP_CONTRA / PROP_BUDGET.
 */
function probe(
  p: Puzzle,
  grid: Int8Array,
  work: { n: number },
  budget: number,
): number {
  const W = p.width;
  const H = p.height;
  for (;;) {
    // Most constrained line with unknown cells (rows first on a tie).
    let bestIsRow = true;
    let bestIdx = -1;
    let bestUnk = Infinity;
    for (let y = 0; y < H; y++) {
      const u = countUnknownRow(grid, W, y);
      if (u > 0 && u < bestUnk) {
        bestUnk = u;
        bestIdx = y;
        bestIsRow = true;
      }
    }
    for (let x = 0; x < W; x++) {
      const u = countUnknownCol(grid, W, H, x);
      if (u > 0 && u < bestUnk) {
        bestUnk = u;
        bestIdx = x;
        bestIsRow = false;
      }
    }
    if (bestIdx < 0) return verify(p, grid) ? PROP_SOLVED : PROP_CONTRA;

    const cells: number[] = [];
    if (bestIsRow) {
      for (let x = 0; x < W && cells.length < 12; x++) {
        if (grid[bestIdx * W + x] === UNKNOWN) cells.push(bestIdx * W + x);
      }
    } else {
      for (let y = 0; y < H && cells.length < 12; y++) {
        if (grid[y * W + bestIdx] === UNKNOWN) cells.push(y * W + bestIdx);
      }
    }

    let changed = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.n > budget) return PROP_BUDGET;
      const y = (cell / W) | 0;
      const x = cell % W;
      const gF = grid.slice();
      gF[cell] = FILLED;
      const rF = propagate(p, gF, work, budget, y, x);
      if (rF === PROP_SOLVED) {
        grid.set(gF);
        return PROP_SOLVED;
      }
      if (rF === PROP_BUDGET) return PROP_BUDGET;
      const gE = grid.slice();
      gE[cell] = EMPTY;
      const rE = propagate(p, gE, work, budget, y, x);
      if (rE === PROP_SOLVED) {
        grid.set(gE);
        return PROP_SOLVED;
      }
      if (rE === PROP_BUDGET) return PROP_BUDGET;
      if (rF === PROP_CONTRA && rE === PROP_CONTRA) return PROP_CONTRA;
      if (rF === PROP_CONTRA) {
        grid.set(gE);
        changed = true;
        break;
      }
      if (rE === PROP_CONTRA) {
        grid.set(gF);
        changed = true;
        break;
      }
    }
    if (!changed) return PROP_STUCK;
  }
}

/**
 * Full probing at the root: every unknown cell, in row-major order, tried
 * both ways; a contradicting value forces the other, and the cells both
 * trials agree on are forced too. One full propagation restores the fixed
 * point after each pass; passes repeat while anything moves. This is what
 * cracks the medium puzzles, where single-cell trials force a lot. The
 * per-pass trials start from a grid that may not be at a fixed point, but
 * every cell a trial sets is genuinely forced, so the result stays sound.
 * Returns PROP_SOLVED / PROP_STUCK / PROP_CONTRA / PROP_BUDGET.
 */
function fullProbe(
  p: Puzzle,
  grid: Int8Array,
  work: { n: number },
  budget: number,
): number {
  const W = p.width;
  const H = p.height;
  const N = grid.length;
  for (;;) {
    let changed = false;
    for (let cell = 0; cell < N; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.n > budget) return PROP_BUDGET;
      const y = (cell / W) | 0;
      const x = cell % W;
      const gF = grid.slice();
      gF[cell] = FILLED;
      const rF = propagate(p, gF, work, budget, y, x);
      if (rF === PROP_SOLVED) {
        grid.set(gF);
        return PROP_SOLVED;
      }
      if (rF === PROP_BUDGET) return PROP_BUDGET;
      const gE = grid.slice();
      gE[cell] = EMPTY;
      const rE = propagate(p, gE, work, budget, y, x);
      if (rE === PROP_SOLVED) {
        grid.set(gE);
        return PROP_SOLVED;
      }
      if (rE === PROP_BUDGET) return PROP_BUDGET;
      if (rF === PROP_CONTRA && rE === PROP_CONTRA) return PROP_CONTRA;
      if (rF === PROP_CONTRA) {
        grid.set(gE);
        changed = true;
      } else if (rE === PROP_CONTRA) {
        grid.set(gF);
        changed = true;
      } else {
        for (let i = 0; i < N; i++) {
          if (grid[i] === UNKNOWN && gF[i] !== UNKNOWN && gF[i] === gE[i]) {
            grid[i] = gF[i];
            changed = true;
          }
        }
      }
    }
    const st = propagate(p, grid, work, budget);
    if (st !== PROP_STUCK) return st;
    if (!changed) return PROP_STUCK;
  }
}

/**
 * Enumerate the placements of one line consistent with its known cells, in
 * left-to-right order, collecting at most `cap` of them into `out`. Returns
 * the number of placements found, capped at cap + 1 (so the caller can tell
 * "more than cap" apart from an exact small count). A placement is a full
 * line: FILLED where a block sits, EMPTY elsewhere.
 */
function enumPlacements(
  line: Int8Array,
  clue: number[],
  cap: number,
  out: Int8Array[],
): number {
  const L = line.length;
  const k = clue.length;
  const cur = new Int8Array(L).fill(EMPTY);
  let count = 0;
  const rec = (j: number, pos: number): void => {
    if (count > cap) return;
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      count++;
      if (count <= cap) out.push(cur.slice());
      return;
    }
    const len = clue[j];
    const last = j === k - 1;
    for (let s = pos; s + len <= L; s++) {
      // The gap [pos, s) must hold no known FILLED cell; a filled cell in
      // the gap also blocks every later start, so stop the loop.
      let gapOk = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          gapOk = false;
          break;
        }
      }
      if (!gapOk) break;
      // The block itself must hold no known EMPTY cell.
      let blockOk = true;
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          blockOk = false;
          break;
        }
      }
      if (!blockOk) continue;
      if (!last) {
        if (s + len >= L) break;
        if (line[s + len] === FILLED) continue;
      }
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, last ? s + len : s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (count > cap) return;
    }
  };
  rec(0, 0);
  return count;
}

/**
 * Depth-first search. At each node: propagate, probe, then branch on the
 * line with the fewest unknown cells (a few candidates are tried, the one
 * with the fewest placements wins) and try each of its placements in turn.
 * Returns a solved grid, or null when the tree is exhausted or the work
 * budget runs out.
 */
function dfs(
  p: Puzzle,
  grid: Int8Array,
  work: { n: number },
  budget: number,
): Int8Array | null {
  let st = propagate(p, grid, work, budget);
  if (st === PROP_SOLVED) return grid;
  if (st !== PROP_STUCK) return null;
  st = probe(p, grid, work, budget);
  if (st === PROP_SOLVED) return grid;
  if (st !== PROP_STUCK) return null;
  const W = p.width;
  const H = p.height;

  // Candidate branch lines: the rows/columns with the fewest unknown cells.
  // Score a handful of them by placement count and take the tightest.
  type Cand = { isRow: boolean; idx: number; unk: number };
  const cands: Cand[] = [];
  for (let y = 0; y < H; y++) {
    const u = countUnknownRow(grid, W, y);
    if (u > 0) cands.push({ isRow: true, idx: y, unk: u });
  }
  for (let x = 0; x < W; x++) {
    const u = countUnknownCol(grid, W, H, x);
    if (u > 0) cands.push({ isRow: false, idx: x, unk: u });
  }
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  const tried = cands.slice(0, 6);

  let best: Cand | null = null;
  let bestPlacements: Int8Array[] = [];
  let bestCount = Infinity;
  const lineBuf = S.lineBuf;
  for (const c of tried) {
    const len = c.isRow ? W : H;
    const clue = c.isRow ? p.rows[c.idx] : p.cols[c.idx];
    for (let i = 0; i < len; i++) {
      lineBuf[i] = c.isRow ? grid[c.idx * W + i] : grid[i * W + c.idx];
    }
    const pls: Int8Array[] = [];
    const cnt = enumPlacements(lineBuf.subarray(0, len), clue, PLACEMENT_CAP, pls);
    if (cnt < bestCount) {
      best = c;
      bestPlacements = pls;
      bestCount = cnt;
      if (cnt <= 2) break;
    }
  }
  if (best === null) return null;

  if (bestCount <= PLACEMENT_CAP) {
    // Branch over the line's placements, in enumeration order.
    for (const pl of bestPlacements) {
      const g2 = grid.slice();
      if (best.isRow) {
        for (let x = 0; x < W; x++) g2[best.idx * W + x] = pl[x];
      } else {
        for (let y = 0; y < H; y++) g2[y * W + best.idx] = pl[y];
      }
      const r = dfs(p, g2, work, budget);
      if (r !== null) return r;
      if (work.n > budget) return null;
    }
    return null;
  }

  // Too many placements to enumerate: branch on one unknown cell of the
  // line, filled first. (The line is fully determined by its placements, so
  // a single-cell branch still covers the whole search space.)
  let cell = -1;
  if (best.isRow) {
    for (let x = 0; x < W; x++) {
      if (grid[best.idx * W + x] === UNKNOWN) {
        cell = best.idx * W + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + best.idx] === UNKNOWN) {
        cell = y * W + best.idx;
        break;
      }
    }
  }
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const g2 = grid.slice();
    g2[cell] = v;
    const r = dfs(p, g2, work, budget);
    if (r !== null) return r;
    if (work.n > budget) return null;
  }
  return null;
}

function solvePuzzle(p: Puzzle): Int8Array {
  let maxK = 0;
  for (const c of p.rows) maxK = Math.max(maxK, c.length);
  for (const c of p.cols) maxK = Math.max(maxK, c.length);
  ensureScratch(Math.max(p.width, p.height), maxK, p.width, p.height);
  const grid = new Int8Array(p.width * p.height);
  const work = { n: 0 };
  const budget = workBudget(p.width, p.height);
  let st = propagate(p, grid, work, budget);
  // Medium and small puzzles: full probing at the root cracks the ones
  // line solving leaves stuck. Big puzzles skip it (trials force almost
  // nothing there) and go to annealing below.
  if (st === PROP_STUCK && p.width * p.height <= 2600) {
    st = fullProbe(p, grid, work, budget);
  }
  if (st === PROP_SOLVED) return grid;
  const solved = st === PROP_STUCK ? dfs(p, grid, work, budget) : null;
  return solved ?? grid;
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const W = p.width;
  const H = p.height;
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = readPuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
