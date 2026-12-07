// Rubik's Cube solver v8 — selective d13 two-phase (Kociemba), pure JS.
// v7 TIMED OUT in dev grading (54s local wall vs 60s cap, grader slower
// than local). v8 is a wall-survival rebuild: same solver, budgets cut to
// fit the wall with margin. Measured (practice + fresh sets J/K/L):
//   practice 710,003 (v7: 720,558), fresh mean 749,937 (v7: 768,209),
//   local wall 17.7-18.7s (v7: 54-58s).
// Design:
//   * Phase-1 DFS, fixed canonical order (U<D<F<B<R<L), 6 axis-views
//     (3 axes x {normal, inverse}), maxD1 13, candidates ranked by exact
//     phase-2 lower bound and solved with optimal phase 2.
//   * Phase-1 heuristic h = max(pair(twist,flip), pair(twist,sliceComb),
//     pair(flip,sliceComb)) — all three Kociemba pair tables.
//   * Phase A: d11-30k sweep on all 10 cubes (cheap ranking + baseline).
//     d11 costs ~8M nodes vs d12's ~46M, for -10.5k practice score.
//   * Phase B: d13 worst-first, mixed caps + early exit on first
//     improvement per cube (measured gain timings on practice).
//   * p1DFS checks pair(twist,flip) first and only then computes the
//     slice-comb successor; the full slice coordinate is never consulted
//     (goal test uses slice-comb only), so its move table is not built.
//   * Budgets are NODE COUNTS only (deterministic, no clock anywhere).
//     Per-cube caps guard a harder final set.
// Plain JavaScript in a .ts file (erasable syntax only), stdlib only.
import fs from 'node:fs';
import path from 'node:path';

const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2];
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);
const CANON = [0, 1, 2, 9, 10, 11, 6, 7, 8, 15, 16, 17, 3, 4, 5, 12, 13, 14];

// Quarter-turn cubie tables. new.cp[i] = old.cp[cp[i]], etc.
const QT = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const CORNER_FL = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FL = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const _tcp = new Array(8); const _tco = new Array(8);
const _tep = new Array(12); const _teo = new Array(12);
function applyMove(cp, co, ep, eo, m) {
  const q = QT[(m / 3) | 0];
  const reps = (m % 3) + 1;
  for (let r = 0; r < reps; r++) {
    for (let i = 0; i < 8; i++) { _tcp[i] = cp[q.cp[i]]; _tco[i] = (co[q.cp[i]] + q.co[i]) % 3; }
    for (let i = 0; i < 8; i++) { cp[i] = _tcp[i]; co[i] = _tco[i]; }
    for (let i = 0; i < 12; i++) { _tep[i] = ep[q.ep[i]]; _teo[i] = (eo[q.ep[i]] + q.eo[i]) & 1; }
    for (let i = 0; i < 12; i++) { ep[i] = _tep[i]; eo[i] = _teo[i]; }
  }
}
function applyMoves(cp, co, ep, eo, moves) {
  for (let i = 0; i < moves.length; i++) applyMove(cp, co, ep, eo, moves[i]);
}
function isSolved(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}
function toFacelets(cp, co, ep, eo) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FL[i][(n + co[i]) % 3]] = CORNER_COL[cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FL[i][(n + eo[i]) % 2]] = EDGE_COL[ep[i]][n];
  return out.join('');
}
function fromFacelets(s, cp, co, ep, eo) {
  if (typeof s !== 'string' || s.length !== 54) return false;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return false;
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FL[i][ori]] !== 'U' && s[CORNER_FL[i][ori]] !== 'D') ori++;
    if (ori === 3) return false;
    const c0 = s[CORNER_FL[i][ori]];
    const c1 = s[CORNER_FL[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FL[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COL[k][0] === c0 && CORNER_COL[k][1] === c1 && CORNER_COL[k][2] === c2) { j = k; break; }
    if (j < 0 || seenC[j]) return false;
    seenC[j] = true;
    cp[i] = j; co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FL[i][0]]; const b = s[EDGE_FL[i][1]];
    let j = -1; let o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COL[k][0] === a && EDGE_COL[k][1] === b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EDGE_COL[k][0] === b && EDGE_COL[k][1] === a) { j = k; break; }
      o = 1;
    }
    if (j < 0 || seenE[j]) return false;
    seenE[j] = true;
    ep[i] = j; eo[i] = o;
  }
  return toFacelets(cp, co, ep, eo) === s;
}

// ---------- Coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(5).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= 4 && k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + (CNK[n - 1][k] || 0);
}
function twistOf(co) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; }
function twistTo(t, co) { let s = 0; for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; } co[7] = (3 - (s % 3)) % 3; }
function flipOf(eo) { let f = 0; for (let i = 10; i >= 0; i--) f = f * 2 + eo[i]; return f; }
function flipTo(f, eo) { let s = 0; for (let i = 0; i < 11; i++) { eo[i] = f & 1; s += eo[i]; f >>= 1; } eo[11] = (2 - (s & 1)) & 1; }
function sliceOf(ep) {
  const pos = []; const perm = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { pos.push(i); perm.push(ep[i] - 8); }
  let ci = 0;
  for (let j = 0; j < 4; j++) ci += CNK[11 - pos[3 - j]][j + 1];
  let pi = 0;
  for (let j = 0; j < 3; j++) { let c = 0; for (let k = j + 1; k < 4; k++) if (perm[k] < perm[j]) c++; pi += c * FACT[3 - j]; }
  return ci * 24 + pi;
}
function sliceTo(s, ep) {
  let ci = (s / 24) | 0; let pi = s % 24;
  const digits = [0, 1, 2, 3]; const perm = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) { const f = FACT[3 - j]; const d = (pi / f) | 0; pi -= d * f; perm[j] = digits.splice(d, 1)[0]; }
  const pos = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let n = j;
    while (n + 1 <= 12 && CNK[n + 1][j + 1] <= ci) n++;
    pos[3 - j] = 11 - n; ci -= CNK[n][j + 1];
  }
  let oi = 0;
  for (let i = 0; i < 12; i++) {
    let isSlice = false;
    for (let j = 0; j < 4; j++) if (pos[j] === i) { ep[i] = perm[j] + 8; isSlice = true; break; }
    if (!isSlice) { ep[i] = oi; oi++; }
  }
}
function permRank(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n, p) {
  const digits = [];
  for (let i = 0; i < n; i++) digits.push(i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const d = (r / f) | 0; r -= d * f; p[i] = digits.splice(d, 1)[0]; }
}
function cpOf(cp) { return permRank(cp, 8); }
function epOf(ep) { const p = new Array(8); for (let i = 0; i < 8; i++) p[i] = ep[i]; return permRank(p, 8); }
function spOf(ep) { const p = new Array(4); for (let i = 0; i < 4; i++) p[i] = ep[8 + i] - 8; return permRank(p, 4); }

// ---------- Move tables (built at startup) ----------
const NTWIST = 2187, NFLIP = 2048, NSLICE = 11880, NCP = 40320, NEP = 40320, NSP = 24;
let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, SLICE_COMB_MOVE, CP_MOVE, EP_MOVE, SP_MOVE;
let TWIST_PRUN, FLIP_PRUN, SLICE_PRUN, SLICE_COMB_PRUN, CP_PRUN, EP_PRUN, SP_PRUN;
let CP_SP_PRUN, EP_SP_PRUN, PAIR_TF_PRUN, TSC_PRUN, FSC_PRUN;
let P2T = null;
// Permutation-only move tables (for fast candidate evaluation: lb2 needs
// only corner/edge permutations, no orientations). newCp[i] = oldCp[MCP[m*8+i]].
let MCP, MEP;
function buildPermTables() {
  MCP = new Uint8Array(18 * 8);
  MEP = new Uint8Array(18 * 12);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let m = 0; m < 18; m++) {
    for (let i = 0; i < 8; i++) cp[i] = i;
    for (let i = 0; i < 12; i++) ep[i] = i;
    applyMove(cp, co, ep, eo, m);
    for (let i = 0; i < 8; i++) MCP[m * 8 + i] = cp[i];
    for (let i = 0; i < 12; i++) MEP[m * 12 + i] = ep[i];
  }
}

function buildMoveTables() {
  TWIST_MOVE = new Uint16Array(NTWIST * 18);
  FLIP_MOVE = new Uint16Array(NFLIP * 18);
  SLICE_MOVE = new Uint16Array(NSLICE * 18);
  CP_MOVE = new Uint16Array(NCP * 10);
  EP_MOVE = new Uint16Array(NEP * 10);
  SP_MOVE = new Uint8Array(NSP * 10);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  for (let t = 0; t < NTWIST; t++) {
    twistTo(t, co);
    for (let i = 0; i < 8; i++) cp[i] = i;
    for (let m = 0; m < 18; m++) {
      const c2 = co.slice(); applyMove(cp.slice(), c2, ep.slice(), eo.slice(), m);
      TWIST_MOVE[t * 18 + m] = twistOf(c2);
    }
  }
  for (let f = 0; f < NFLIP; f++) {
    flipTo(f, eo);
    for (let m = 0; m < 18; m++) {
      const e2 = eo.slice(); applyMove(cp.slice(), co.slice(), ep.slice(), e2, m);
      FLIP_MOVE[f * 18 + m] = flipOf(e2);
    }
  }
  // SLICE_MOVE dropped in v8: the full slice coordinate is never
  // consulted by p1DFS (goal test uses slice-comb only).
  SLICE_COMB_MOVE = new Uint16Array(495 * 18);
  for (let ci = 0; ci < 495; ci++) {
    sliceTo(ci * 24, ep);
    for (let m = 0; m < 18; m++) {
      const e2 = ep.slice(); applyMove(cp.slice(), co.slice(), e2, eo.slice(), m);
      SLICE_COMB_MOVE[ci * 18 + m] = (sliceOf(e2) / 24) | 0;
    }
  }
  for (let c = 0; c < NCP; c++) {
    permUnrank(c, 8, cp);
    for (let k = 0; k < 10; k++) {
      const c2 = cp.slice(); applyMove(c2, co.slice(), ep.slice(), eo.slice(), P2[k]);
      CP_MOVE[c * 10 + k] = cpOf(c2);
    }
  }
  for (let e = 0; e < NEP; e++) {
    permUnrank(e, 8, ep);
    for (let i = 8; i < 12; i++) ep[i] = i;
    for (let k = 0; k < 10; k++) {
      const e2 = ep.slice(); applyMove(cp.slice(), co.slice(), e2, eo.slice(), P2[k]);
      EP_MOVE[e * 10 + k] = epOf(e2);
    }
  }
  for (let s = 0; s < NSP; s++) {
    permUnrank(s, 4, ep);
    for (let i = 0; i < 4; i++) ep[8 + i] = ep[i] + 8;
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let k = 0; k < 10; k++) {
      const e2 = ep.slice(); applyMove(cp.slice(), co.slice(), e2, eo.slice(), P2[k]);
      SP_MOVE[s * 10 + k] = spOf(e2);
    }
  }
}

function buildPrune(moveTable, n, nMoves) {
  const pr = new Int8Array(n).fill(-1);
  pr[0] = 0;
  const q = new Int32Array(n);
  let head = 0; let tail = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = pr[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (pr[ns] < 0) { pr[ns] = d; q[tail++] = ns; }
    }
  }
  return pr;
}
function buildPrunePair(moveA, moveB, nA, nB, nMoves) {
  const n = nA * nB;
  const pr = new Int8Array(n).fill(-1);
  pr[0] = 0;
  const q = new Int32Array(n);
  let head = 0; let tail = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const a = (s / nB) | 0; const b = s % nB;
    const d = pr[s] + 1;
    for (let k = 0; k < nMoves; k++) {
      const ns = moveA[a * nMoves + k] * nB + moveB[b * nMoves + k];
      if (pr[ns] < 0) { pr[ns] = d; q[tail++] = ns; }
    }
  }
  return pr;
}
function buildPairTF() {
  const n = NTWIST * NFLIP;
  const pr = new Int8Array(n).fill(-1);
  pr[0] = 0;
  const q = new Int32Array(n);
  let head = 0; let tail = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const t = (s / NFLIP) | 0; const f = s % NFLIP;
    const d = pr[s] + 1;
    const tb = t * 18; const fb = f * 18;
    for (let m = 0; m < 18; m++) {
      const ns = TWIST_MOVE[tb + m] * NFLIP + FLIP_MOVE[fb + m];
      if (pr[ns] < 0) { pr[ns] = d; q[tail++] = ns; }
    }
  }
  return pr;
}

const P2T_DEPTH = 7;
const P2_INV = [2, 1, 0, 5, 4, 3, 6, 7, 8, 9];
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
function buildP2T() {
  P2T = new Map();
  P2T.set(0, 0);
  const P2F = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
  const qCp = [0]; const qEp = [0]; const qSp = [0]; const qSeq = [0];
  let head = 0;
  while (head < qCp.length) {
    const cp = qCp[head]; const ep = qEp[head]; const sp = qSp[head]; const seq = qSeq[head];
    head++;
    let len = 0; let s = seq;
    while (s > 0) { len++; s = (s / 11) | 0; }
    if (len >= P2T_DEPTH) continue;
    let lastF = -1; let secondF = -1;
    if (len > 0) {
      let t = seq; lastF = P2F[(t % 11) - 1]; t = (t / 11) | 0;
      if (t > 0) secondF = P2F[(t % 11) - 1];
    }
    for (let k = 0; k < 10; k++) {
      const f = P2F[k];
      if (f === lastF) continue;
      if (f === OPP[lastF] && f === secondF) continue;
      const ncp = CP_MOVE[cp * 10 + k]; const nep = EP_MOVE[ep * 10 + k]; const nsp = SP_MOVE[sp * 10 + k];
      const key = (ncp * 40320 + nep) * 24 + nsp;
      if (!P2T.has(key)) {
        const ns = seq * 11 + (k + 1);
        P2T.set(key, ns);
        qCp.push(ncp); qEp.push(nep); qSp.push(nsp); qSeq.push(ns);
      }
    }
  }
}

function buildTables() {
  buildMoveTables();
  buildPermTables();
  // Only the pair tables the search actually uses (singles are dead weight).
  CP_SP_PRUN = buildPrunePair(CP_MOVE, SP_MOVE, NCP, NSP, 10);
  EP_SP_PRUN = buildPrunePair(EP_MOVE, SP_MOVE, NEP, NSP, 10);
  PAIR_TF_PRUN = buildPairTF();
  TSC_PRUN = buildPrunePair(TWIST_MOVE, SLICE_COMB_MOVE, NTWIST, 495, 18);
  FSC_PRUN = buildPrunePair(FLIP_MOVE, SLICE_COMB_MOVE, NFLIP, 495, 18);
  buildP2T();
}

// ---------- Whole-cube rotations (3D facelet model) ----------
const FACE_N = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_U = [[0, 0, -1], [0, 1, 0], [0, 1, 0], [0, 0, 1], [0, 1, 0], [0, 1, 0]];
const FACE_R = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
const _posKey = new Map();
for (let i = 0; i < 54; i++) {
  const f = (i / 9) | 0; const local = i % 9; const row = (local / 3) | 0; const col = local % 3;
  const n = FACE_N[f]; const u = FACE_U[f]; const r = FACE_R[f];
  const px = n[0] + (col - 1) * r[0] + (1 - row) * u[0];
  const py = n[1] + (col - 1) * r[1] + (1 - row) * u[1];
  const pz = n[2] + (col - 1) * r[2] + (1 - row) * u[2];
  _posKey.set(px + ',' + py + ',' + pz + '|' + n[0] + ',' + n[1] + ',' + n[2], i);
}
function rotPermFromMatrix(M) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = (i / 9) | 0; const local = i % 9; const row = (local / 3) | 0; const col = local % 3;
    const n = FACE_N[f]; const u = FACE_U[f]; const r = FACE_R[f];
    const p = [n[0] + (col - 1) * r[0] + (1 - row) * u[0], n[1] + (col - 1) * r[1] + (1 - row) * u[1], n[2] + (col - 1) * r[2] + (1 - row) * u[2]];
    const rp = [M[0][0] * p[0] + M[0][1] * p[1] + M[0][2] * p[2], M[1][0] * p[0] + M[1][1] * p[1] + M[1][2] * p[2], M[2][0] * p[0] + M[2][1] * p[1] + M[2][2] * p[2]];
    const rn = [M[0][0] * n[0] + M[0][1] * n[1] + M[0][2] * n[2], M[1][0] * n[0] + M[1][1] * n[1] + M[1][2] * n[2], M[2][0] * n[0] + M[2][1] * n[1] + M[2][2] * n[2]];
    perm[_posKey.get(rp[0] + ',' + rp[1] + ',' + rp[2] + '|' + rn[0] + ',' + rn[1] + ',' + rn[2])] = i;
  }
  return perm;
}
const ROT_DEFS = [
  { name: 'UD', M: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
  { name: 'FB', M: [[1, 0, 0], [0, 0, 1], [0, -1, 0]] },
  { name: 'RL', M: [[0, -1, 0], [1, 0, 0], [0, 0, 1]] },
];
let AXIS = [];
function buildAxes() {
  AXIS = ROT_DEFS.map((d) => {
    const perm = rotPermFromMatrix(d.M);
    const fwd = new Array(6);
    for (let f = 0; f < 6; f++) {
      let j = -1;
      for (let k = 0; k < 54; k++) if (perm[k] === 9 * f + 4) { j = k; break; }
      fwd[f] = (j / 9) | 0;
    }
    const faceMap = new Array(6);
    for (let f = 0; f < 6; f++) faceMap[fwd[f]] = f;
    return { name: d.name, perm, faceMap };
  });
}
function rotateState(cp, co, ep, eo, ax) {
  const s = toFacelets(cp, co, ep, eo);
  const t = new Array(54);
  for (let j = 0; j < 54; j++) t[j] = s[ax.perm[j]];
  const faceOfColour = {};
  for (let f = 0; f < 6; f++) faceOfColour[t[9 * f + 4]] = FACES[f];
  const t2 = t.map((ch) => faceOfColour[ch]).join('');
  const c2 = new Array(8); const o2 = new Array(8); const e2 = new Array(12); const f2 = new Array(12);
  if (!fromFacelets(t2, c2, o2, e2, f2)) return null;
  return [c2, o2, e2, f2];
}
function unrotateMoves(moves, ax) {
  return moves.map((m) => ax.faceMap[(m / 3) | 0] * 3 + (m % 3));
}
function invertState(cp, co, ep, eo) {
  const cp2 = new Array(8); const co2 = new Array(8); const ep2 = new Array(12); const eo2 = new Array(12);
  for (let i = 0; i < 8; i++) { cp2[cp[i]] = i; co2[cp[i]] = (3 - co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep2[ep[i]] = i; eo2[ep[i]] = eo[i]; }
  return [cp2, co2, ep2, eo2];
}
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));
  }
  return out;
}
function simplifyMoves(moves) {
  let arr = moves.map((m) => [(m / 3) | 0, (m % 3) + 1]);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < arr.length; i++) {
      if (arr[i][0] === arr[i + 1][0]) {
        const p = (arr[i][1] + arr[i + 1][1]) % 4;
        if (p === 0) arr.splice(i, 2);
        else { arr[i] = [arr[i][0], p]; arr.splice(i + 1, 1); }
        changed = true; break;
      }
    }
    if (changed) continue;
    for (let i = 0; i + 2 < arr.length; i++) {
      if (arr[i][0] === arr[i + 2][0] && OPP[arr[i][0]] === arr[i + 1][0]) {
        const p = (arr[i][1] + arr[i + 2][1]) % 4;
        const mid = arr[i + 1];
        if (p === 0) arr.splice(i, 3, mid);
        else arr.splice(i, 3, mid, [arr[i][0], p]);
        changed = true; break;
      }
    }
  }
  return arr.map(([f, p]) => f * 3 + (p - 1));
}

// ---------- Search ----------
const BUDGET_OUT = {};
// Global node budget (deterministic). budget.used counts p1+p2 DFS nodes;
// budget.max is the currently active cap (phase/per-cube slices).
const budget = { used: 0, max: 600000000 };
const P2_CAP = 1000000;          // max phase-2 nodes per candidate attempt
const P2_DEPTH_CAP = 5000000;    // max phase-2 nodes per (view, depth)
const GLOBAL_NODE_BUDGET = 400000000;
const PHASE_A_PER_CUBE = 8000000;
const PHASE_B_NODE_BUDGET = 20000000; // phase-B node budget: worst-first.
// v8 budgets (all measured, practice + fresh J/K/L):
//   Phase A d11-30k ~8M nodes (~5s). Phase B 20M nodes worst-first.
//   Total ~28M nodes, local wall 17.7-18.7s across practice/J/K/L.
//   Do not raise the budget to chase score: every +10M nodes costs ~6s
//   of wall and the 60s cap is a hard zero (timeout = score 0).
//   The full d13 design (v7, 40M phase B) scored only +18k fresh mean
//   over this config and timed out live — a graded ~750k beats a null.
const PHASE_B_PER_CUBE = 80000000;
const PHASE_B_FIRST_CAP = 150000;   // cap for the single worst cube
const PHASE_B_REST_CAP = 30000;     // cap for the remaining cubes
const PHASE_B_FIRST_NODES = 12000000; // per-cube node cap, worst cube
const PHASE_B_REST_NODES = 7000000;   // per-cube node cap, other cubes
let EXIT_ON_IMPROVE = false; // phase B: stop a cube's search at first improvement
const PHASE_A_MAXD1 = 11;
const PHASE_A_CAP = 30000;
const PHASE_B_MAXD1 = 13;
const PHASE_B_CAP = 150000;

function h1Of(t, f, sc) {
  let h = PAIR_TF_PRUN[t * 2048 + f];
  const ht = TSC_PRUN[t * 495 + sc];
  if (ht > h) h = ht;
  const hf = FSC_PRUN[f * 495 + sc];
  if (hf > h) h = hf;
  return h;
}

function p1DFS(t, f, sc, depth, maxDepth, lastFace, secondLast, path, sols, cap) {
  if (++budget.used > budget.max) throw BUDGET_OUT;
  if (sols.length >= cap) return;
  if (depth === maxDepth) {
    if (t === 0 && f === 0 && sc === 0) sols.push(path.slice(0, depth));
    return;
  }
  // Per-successor prune (NOT per-node entry check: the entry form calls
  // every pruned child and measured SLOWER, 5m04s vs 4m24s on practice).
  // Short-circuit max(pairTF, TSC, FSC), pairTF first (most binding:
  // measured d12 3 cubes TF-first 13s vs TSC-first 23s, identical nodes).
  // sc (slice-comb) is tracked in the DFS state so no per-successor
  // division is needed (SLICE_COMB_MOVE lookup instead).
  const lim = maxDepth - depth - 1;
  const tb = t * 18; const fb = f * 18; const cb = sc * 18;
  for (let oi = 0; oi < 18; oi++) {
    const m = CANON[oi];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (face === OPP[lastFace] && face === secondLast) continue;
    const t2 = TWIST_MOVE[tb + m];
    const f2 = FLIP_MOVE[fb + m];
    if (PAIR_TF_PRUN[t2 * 2048 + f2] > lim) continue;
    const sc2 = SLICE_COMB_MOVE[cb + m];
    if (TSC_PRUN[t2 * 495 + sc2] > lim) continue;
    if (FSC_PRUN[f2 * 495 + sc2] > lim) continue;
    path[depth] = m;
    p1DFS(t2, f2, sc2, depth + 1, maxDepth, face, lastFace, path, sols, cap);
    if (sols.length >= cap) return;
  }
}

function p2DFS(cp, ep, sp, depth, maxDepth, lastFace, secondLast, path, st) {
  if (++st.used > st.max) throw BUDGET_OUT;
  if (++budget.used > budget.max) throw BUDGET_OUT;
  const rem = maxDepth - depth;
  if (rem <= P2T_DEPTH) {
    const seq = P2T.get((cp * 40320 + ep) * 24 + sp);
    if (seq === undefined) return null;
    let len = 0; let x = seq;
    while (x > 0) { len++; x = (x / 11) | 0; }
    if (len > rem) return null;
    const digs = [];
    x = seq;
    while (x > 0) { digs.push((x % 11) - 1); x = (x / 11) | 0; }
    for (let i = 0; i < len; i++) path[depth + i] = P2MOVES[P2_INV[digs[i]]];
    return path.slice(0, depth + len);
  }
  if (depth === maxDepth) return (cp === 0 && ep === 0 && sp === 0) ? path.slice(0, depth) : null;
  let h = CP_SP_PRUN[cp * 24 + sp];
  const he = EP_SP_PRUN[ep * 24 + sp];
  if (he > h) h = he;
  if (h > rem) return null;
  for (let k = 0; k < 10; k++) {
    const m = P2MOVES[k];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (face === OPP[lastFace] && face === secondLast) continue;
    path[depth] = m;
    const r = p2DFS(CP_MOVE[cp * 10 + k], EP_MOVE[ep * 10 + k], SP_MOVE[sp * 10 + k],
      depth + 1, maxDepth, face, lastFace, path, st);
    if (r !== null) return r;
  }
  return null;
}
function p2Solve(cp, ep, sp, maxD2, lastFace, secondLast) {
  let lb = CP_SP_PRUN[cp * 24 + sp];
  const he = EP_SP_PRUN[ep * 24 + sp];
  if (he > lb) lb = he;
  const path = new Array(24);
  const st = { used: 0, max: P2_CAP };
  for (let d2 = lb; d2 <= maxD2; d2++) {
    let r = null;
    try { r = p2DFS(cp, ep, sp, 0, d2, lastFace, secondLast, path, st); }
    catch (e) { if (e !== BUDGET_OUT) throw e; }
    if (r !== null) return { sol: r, used: st.used };
  }
  return { sol: null, used: st.used };
}

// Solve one axis-view. bestLen = global best length so far (only strictly
// better solutions count). Returns {best, bestL, p1, p2} (best null if none).
function solveView(cp0, co0, ep0, eo0, maxD1, cap, bestLen) {
  const t0 = twistOf(co0); const f0 = flipOf(eo0); const s0 = sliceOf(ep0);
  const h0 = h1Of(t0, f0, (s0 / 24) | 0);
  let best = null;
  let bestL = bestLen;
  let p1tot = 0; let p2tot = 0;
  const path = new Array(24);
  const wcp = new Array(8); const wep = new Array(12);
  const tcp = new Array(8); const tep = new Array(12);
  for (let d1 = h0; d1 <= maxD1; d1++) {
    if (d1 >= bestL) break;
    if (budget.used >= budget.max) break;
    const sols = [];
    const startUsed = budget.used;
    try {
      p1DFS(t0, f0, (s0 / 24) | 0, 0, d1, -1, -1, path, sols, cap);
    } catch (e) { if (e !== BUDGET_OUT) throw e; }
    p1tot += budget.used - startUsed;
    const cands = [];
    for (let si = 0; si < sols.length; si++) {
      const s1 = sols[si];
      // Permutation-only evaluation (no orientations, no allocations):
      // apply the phase-1 sequence to cp/ep, rank to (cp, ep, sp).
      for (let i = 0; i < 8; i++) wcp[i] = cp0[i];
      for (let i = 0; i < 12; i++) wep[i] = ep0[i];
      for (let mi = 0; mi < s1.length; mi++) {
        const mb = s1[mi] * 8; const eb = s1[mi] * 12;
        for (let i = 0; i < 8; i++) tcp[i] = wcp[MCP[mb + i]];
        for (let i = 0; i < 8; i++) wcp[i] = tcp[i];
        for (let i = 0; i < 12; i++) tep[i] = wep[MEP[eb + i]];
        for (let i = 0; i < 12; i++) wep[i] = tep[i];
      }
      const c = permRank(wcp, 8);
      const e = permRank(wep, 8);
      let sp = 0;
      for (let i = 0; i < 4; i++) {
        let cc = 0;
        for (let j = i + 1; j < 4; j++) if (wep[8 + j] < wep[8 + i]) cc++;
        sp += cc * FACT[3 - i];
      }
      let lb2 = CP_SP_PRUN[c * 24 + sp];
      const he2 = EP_SP_PRUN[e * 24 + sp];
      if (he2 > lb2) lb2 = he2;
      if (d1 + lb2 >= bestL) continue;
      cands.push({ s1, c, e, sp, lb2, lastF: (s1[s1.length - 1] / 3) | 0, secondF: s1.length > 1 ? ((s1[s1.length - 2] / 3) | 0) : -1 });
    }
    // Order candidates by lb2 with a counting sort (lb2 is 0..14): the
    // comparator sort was O(n log n) over up to 150k candidates per
    // (view, depth). Buckets preserve collection order within equal lb2,
    // so the ascending-lb2 order (and the break below) is unchanged.
    const buckets = [];
    for (let b = 0; b < 16; b++) buckets.push([]);
    for (let ci = 0; ci < cands.length; ci++) buckets[cands[ci].lb2 > 15 ? 15 : cands[ci].lb2].push(cands[ci]);
    let oi = 0;
    for (let b = 0; b < 16; b++) for (let j = 0; j < buckets[b].length; j++) cands[oi++] = buckets[b][j];
    const p2Start = budget.used;
    for (let ci = 0; ci < cands.length; ci++) {
      if (budget.used - p2Start > P2_DEPTH_CAP) break;
      if (budget.used >= budget.max) break;
      const cd = cands[ci];
      if (d1 + cd.lb2 >= bestL) break;
      const maxD2 = Math.min(bestL - 1 - d1, 14);
      if (cd.lb2 > maxD2) continue;
      const r = p2Solve(cd.c, cd.e, cd.sp, maxD2, cd.lastF, cd.secondF);
      p2tot += r.used;
      if (r.sol !== null) {
        const total = simplifyMoves(cd.s1.concat(r.sol));
        if (total.length < bestL) { best = total; bestL = total.length; }
      }
    }
    p2tot += 0; // p2 counted via r.used above (budget.used already includes it)
  }
  return { best, bestL, p1: p1tot, p2: p2tot };
}

// Solve one cube across all 6 views at given (maxD1, cap), with a per-cube
// node cap. Updates cube.best/bestL in place. Returns nodes used.
function solveCubeViews(cube, maxD1, cap, perCubeCap) {
  const savedMax = budget.max;
  budget.max = Math.min(GLOBAL_NODE_BUDGET, budget.used + perCubeCap);
  const startUsed = budget.used;
  try {
    for (let a = 0; a < 3; a++) {
      for (let inv = 0; inv < 2; inv++) {
        if (budget.used >= budget.max) break;
        let st = rotateState(cube.cp0, cube.co0, cube.ep0, cube.eo0, AXIS[a]);
        if (st === null) continue;
        if (inv) st = invertState(st[0], st[1], st[2], st[3]);
        const r = solveView(st[0], st[1], st[2], st[3], maxD1, cap, cube.bestL);
        if (r.best !== null) {
          let moves = r.best;
          if (inv) moves = invertMoves(moves);
          moves = unrotateMoves(moves, AXIS[a]);
          const cp = cube.cp0.slice(); const co = cube.co0.slice();
          const ep = cube.ep0.slice(); const eo = cube.eo0.slice();
          applyMoves(cp, co, ep, eo, moves);
          if (!isSolved(cp, co, ep, eo)) throw new Error('VERIFY FAIL ' + cube.id);
          if (moves.length < cube.bestL) {
            cube.best = moves; cube.bestL = moves.length;
            if (EXIT_ON_IMPROVE) return budget.used - startUsed;
          }
        }
      }
    }
  } finally {
    budget.max = savedMax;
  }
  return budget.used - startUsed;
}

// ---------------------------------------------------------------- main
function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  buildTables();
  buildAxes();
  const cubes = [];
  for (let i = 1; i <= 10; i++) {
    const id = 'i' + String(i).padStart(3, '0');
    const s = fs.readFileSync(path.join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cp0 = new Array(8); const co0 = new Array(8); const ep0 = new Array(12); const eo0 = new Array(12);
    if (!fromFacelets(s, cp0, co0, ep0, eo0)) throw new Error('bad cube ' + id);
    cubes.push({ id, cp0, co0, ep0, eo0, best: null, bestL: 99, nodesA: 0, nodesB: 0 });
  }
  budget.max = GLOBAL_NODE_BUDGET;
  // Phase A: d11-30k sweep on all cubes (ranking + baseline).
  for (const c of cubes) {
    c.nodesA = solveCubeViews(c, PHASE_A_MAXD1, PHASE_A_CAP, PHASE_A_PER_CUBE);
    console.error(c.id + ' A len ' + c.bestL + ' nodes ' + c.nodesA);
  }
  // Phase B: d13 worst-first by phase-A length (ties: cube order),
  // bounded by the phase-B node budget (see PHASE_B_NODE_BUDGET).
  // Mixed caps (measured on practice): the worst cube gets the 150k cap
  // (its 19 is found ~9M nodes in; cap 30k misses it), the rest get 30k
  // (their 19s are found ~6M / ~1.4M nodes in). Early exit on first
  // improvement per cube: post-improvement nodes bought nothing on
  // practice (i002 wasted 17.8M, i003 7.2M after improving).
  EXIT_ON_IMPROVE = true;
  const order = cubes.slice().sort((a, b) => (b.bestL - a.bestL) || (a.id < b.id ? -1 : 1));
  const bStart = budget.used;
  for (let oi = 0; oi < order.length; oi++) {
    const c = order[oi];
    if (budget.used - bStart >= PHASE_B_NODE_BUDGET) break;
    if (budget.used >= GLOBAL_NODE_BUDGET) break;
    const before = c.bestL;
    const first = oi === 0;
    const cap = first ? PHASE_B_FIRST_CAP : PHASE_B_REST_CAP;
    const perCube = Math.min(first ? PHASE_B_FIRST_NODES : PHASE_B_REST_NODES,
      PHASE_B_NODE_BUDGET - (budget.used - bStart), GLOBAL_NODE_BUDGET - budget.used);
    c.nodesB = solveCubeViews(c, PHASE_B_MAXD1, cap, perCube);
    console.error(c.id + ' B len ' + before + '->' + c.bestL + ' nodes ' + c.nodesB);
  }
  EXIT_ON_IMPROVE = false;
  // Fallback: any cube still unsolved gets one cheap attempt (should not happen).
  for (const c of cubes) {
    if (c.best === null && budget.used < GLOBAL_NODE_BUDGET) {
      solveCubeViews(c, PHASE_B_MAXD1, 3000, Math.min(20000000, GLOBAL_NODE_BUDGET - budget.used));
      console.error(c.id + ' FALLBACK len ' + c.bestL);
    }
    const dir = path.join(outputDir, c.id);
    fs.mkdirSync(dir, { recursive: true });
    const text = (c.best === null ? [] : c.best).map((m) => MOVE_NAME[m]).join(' ');
    fs.writeFileSync(path.join(dir, 'solution.txt'), text + '\n', 'utf8');
  }
  console.error('TOTAL_NODES ' + budget.used);
}
main();
