// Rubik's Cube solver v2 — make.fun bounty rubiks-cube-solver-01-run-20261206.
// Written from scratch for this entry (no code copied from any existing
// solver). v1 (submitted, submission 01a24a15-6d67-734c-b362-a59e28f2d6ae)
// stays untouched as the safety net; this file is the v2 entry.
//
// Design (v2-design.md, measured, not guessed):
//  - Pass A secures a first solution (<=22 moves) for every cube.
//  - Pass B improves with a fair share per cube, split evenly over 6 search
//    variants: the identity cube, the cube rotated onto the F and R axes,
//    the inverse cube, and the inverse of each rotated cube. A variant only
//    replaces the current best when it is strictly shorter.
//  - The node budget is TOTAL_NODES = 575,000,000 counted nodes (~28-31 s
//    here, ~45 s worst case on a 1.5x slower grader — a 13-15 s cushion
//    under the 60 s wall). Budget is counted nodes, never the clock, so two
//    executions write identical bytes. Nothing here reads the wall clock.
//  - No combined pruning table, no combined transitions: both were measured
//    and discarded (the twist x flip table costs +36% wall per node for no
//    measured gain; combined transitions are 2.3x slower than separate
//    lookups because the small tables are cache-resident and the combined
//    ones are not).
//  - No shared pool without per-cube caps (starvation trap: one cube once
//    burned 595 of 600M nodes alone). No rounds with small capped attempts
//    that restart the same total (measured worse: 636,474 vs 663,744).
//
// Cube model: cubie form {cp, co, ep, eo}.
//   cp[i] = cubie at corner position i, co[i] its orientation (0..2)
//   ep[i] = cubie at edge position i,   eo[i] its orientation (0..1)
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                   8 FR, 9 FL, 10 BL, 11 BR (8..11 are middle-slice edges).
// A move object M means: after the move, position `to` holds the cubie that
// was at position M.cp[to] (edges likewise), with orientation M.co[to] added.
// Composing "do A, then B": C.cp[to] = A.cp[B.cp[to]],
// C.co[to] = (A.co[B.cp[to]] + B.co[to]) % 3 (edges: % 2).
// Move number m = face * 3 + power, face order U R F D L B, power 0 = quarter
// turn clockwise, 1 = half turn, 2 = counter-clockwise quarter turn.

export const FACES = 'URFDLB';
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- 3D facelet model
// Facelet index = face * 9 + row * 3 + col, faces read row by row as seen from
// outside the cube (U on top, F at the bottom of U's picture and at the top
// of D's). Each facelet has a cubie position (x, y, z in -1..1) and an outward
// normal; the mapping below is read straight off the cube net.
const FL_POS = [];
const FL_NOR = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let pos, nor;
      if (f === 0) { pos = [c - 1, 1, r - 1]; nor = [0, 1, 0]; }       // U
      else if (f === 1) { pos = [1, 1 - r, 1 - c]; nor = [1, 0, 0]; }  // R
      else if (f === 2) { pos = [c - 1, 1 - r, 1]; nor = [0, 0, 1]; }  // F
      else if (f === 3) { pos = [c - 1, -1, 1 - r]; nor = [0, -1, 0]; }// D
      else if (f === 4) { pos = [-1, 1 - r, c - 1]; nor = [-1, 0, 0]; }// L
      else { pos = [1 - c, 1 - r, -1]; nor = [0, 0, -1]; }             // B
      FL_POS.push(pos);
      FL_NOR.push(nor);
    }
  }
}
const FL_INDEX = new Map();
for (let i = 0; i < 54; i++) FL_INDEX.set(FL_POS[i].join(',') + '|' + FL_NOR[i].join(','), i);

// A face turn, clockwise as seen looking at the face, is a rotation by -90
// degrees about the face's outward normal (right-hand rule: a positive
// rotation about an axis looks counter-clockwise from the positive side).
// U/R/F rotate -90 about +y/+x/+z; D/L/B rotate +90 about +y/+x/+z.
const ROTS = [
  (p) => [-p[2], p[1], p[0]],  // U: -90 about +y
  (p) => [p[0], p[2], -p[1]],  // R: -90 about +x
  (p) => [p[1], -p[0], p[2]],  // F: -90 about +z
  (p) => [p[2], p[1], -p[0]],  // D: +90 about +y
  (p) => [p[0], -p[2], p[1]],  // L: +90 about +x
  (p) => [-p[1], p[0], p[2]],  // B: +90 about +z
];
const IN_LAYER = [
  (p) => p[1] === 1, (p) => p[0] === 1, (p) => p[2] === 1,
  (p) => p[1] === -1, (p) => p[0] === -1, (p) => p[2] === -1,
];

// Facelet permutation of one clockwise quarter turn of face f:
// perm[i] = the facelet whose sticker ends up in slot i.
function faceletPerm(f) {
  const rot = ROTS[f];
  const inLayer = IN_LAYER[f];
  const dest = new Int32Array(54);
  for (let i = 0; i < 54; i++) {
    if (!inLayer(FL_POS[i])) { dest[i] = i; continue; }
    const np = rot(FL_POS[i]);
    const nn = rot(FL_NOR[i]);
    dest[i] = FL_INDEX.get(np.join(',') + '|' + nn.join(','));
  }
  const perm = new Int32Array(54);
  for (let i = 0; i < 54; i++) perm[dest[i]] = i;
  return perm;
}
const FACELET_PERM = [0, 1, 2, 3, 4, 5].map(faceletPerm);

function applyFaceletPerm(facelets, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = facelets[perm[i]];
  return out;
}

// ---------------------------------------------------------------- cubie extraction
// Corner slots [U/D-face slot, ...] and their home colour triples; edge slots
// [first, second] and their home colour pairs. Slot order follows the net.
const CORNER_SLOTS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_SLOTS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const CORNER_ID = new Map(CORNER_COLOR.map((c, i) => [c, i]));
const EDGE_ID = new Map(EDGE_COLOR.map((c, i) => [c, i]));

// The cubie state a 54-letter facelet array names, or null when it names none.
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const sl = CORNER_SLOTS[i];
    let o = 0;
    while (o < 3 && s[sl[o]] !== 'U' && s[sl[o]] !== 'D') o++;
    if (o === 3) return null;
    const key = s[sl[o]] + s[sl[(o + 1) % 3]] + s[sl[(o + 2) % 3]];
    const j = CORNER_ID.get(key);
    if (j === undefined || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = o;
  }
  for (let i = 0; i < 12; i++) {
    const sl = EDGE_SLOTS[i];
    const a = s[sl[0]];
    const b = s[sl[1]];
    let j = EDGE_ID.get(a + b);
    let o = 0;
    if (j === undefined) {
      j = EDGE_ID.get(b + a);
      o = 1;
    }
    if (j === undefined || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

export function faceletsOf(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_SLOTS[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_SLOTS[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

export const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
export const solvedCube = () => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
export const isSolved = (c) => {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
};

// The six basic quarter turns, derived from the facelet model (not copied):
// apply the facelet permutation to a solved cube and read off the cubies.
function deriveBasicMoves() {
  const moves = [];
  for (let f = 0; f < 6; f++) {
    const facelets = applyFaceletPerm(SOLVED_FACELETS.split(''), FACELET_PERM[f]);
    const m = cubeFromFacelets(facelets.join(''));
    if (m === null) throw new Error('facelet model is inconsistent');
    moves.push(m);
  }
  return moves;
}
export const BASIC = deriveBasicMoves();

// Compose: the state after doing A and then B.
export function compose(A, B) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = A.cp[B.cp[i]];
    co[i] = (A.co[B.cp[i]] + B.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = A.ep[B.ep[i]];
    eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The move object for move number m (face*3+power): the quarter turn applied
// power+1 times.
const MOVE_OBJ = [];
for (let f = 0; f < 6; f++) {
  let q = BASIC[f];
  MOVE_OBJ.push(q);
  MOVE_OBJ.push(compose(q, q));
  MOVE_OBJ.push(compose(compose(q, q), q));
}
export function applyMove(c, m) {
  return compose(c, MOVE_OBJ[m]);
}
export function applyMoves(c, moves) {
  let s = c;
  for (const m of moves) s = compose(s, MOVE_OBJ[m]);
  return s;
}
export function parseMoves(text) {
  const out = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const mm = /^([URFDLB])([2']?)$/.exec(tok);
    if (mm === null) return null;
    out.push(FACES.indexOf(mm[1]) * 3 + (mm[2] === '' ? 0 : mm[2] === '2' ? 1 : 2));
  }
  return out;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1];
for (let i = 1; i <= 12; i++) FACT.push(FACT[i - 1] * i);
const CNK = Array.from({ length: 13 }, () => new Array(13).fill(0));
for (let n = 0; n <= 12; n++) {
  CNK[n][0] = 1;
  CNK[n][n] = 1;
  for (let k = 1; k < n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Rank of the chosen-set positions (0..n-1, ascending) among all C(n,k).
function combRank(pos, n) {
  let r = 0;
  for (let i = 0; i < pos.length; i++) {
    if (pos[i] >= i) r += CNK[pos[i]][i + 1];
  }
  return r;
}
function combUnrank(r, k, n) {
  const out = [];
  let x = n - 1;
  for (let i = k; i >= 1; i--) {
    while (CNK[x][i] > r) x--;
    out.unshift(x);
    r -= CNK[x][i];
    x--;
  }
  return out;
}

// Rank of a permutation (0..n-1) by inversion count (Lehmer code).
function lehmerRank(perm) {
  const n = perm.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    r = r * (n - i) + c;
  }
  return r;
}
function lehmerUnrank(r, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = [];
  let m = r;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(m / f);
    m -= q * f;
    out.push(pool.splice(q, 1)[0]);
  }
  return out;
}
function parityOf(perm) {
  let inv = 0;
  for (let i = 0; i < perm.length; i++) {
    for (let j = i + 1; j < perm.length; j++) if (perm[j] < perm[i]) inv++;
  }
  return inv % 2;
}

// ---------------------------------------------------------------- coordinates
// twist: base-3 number of the corner orientations; the 8th is forced by the
// twist sum, so only the first 7 are stored.
export const N_TWIST = 2187;
export function twistGet(c) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + c.co[i];
  return v;
}
function twistSet(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// flip: base-2 number of the edge orientations; the 12th is forced, so only
// the first 11 are stored.
export const N_FLIP = 2048;
export function flipGet(c) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i];
  return v;
}
function flipSet(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    sum += eo[i];
  }
  eo[11] = (2 - (sum % 2)) % 2;
  return eo;
}

// slice: the positions of the 4 middle-slice edges (8..11) among all 12 edge
// positions, ranked from the far end so that the solved state is rank 0.
export const N_SLICE = 495;
export function slicePosGet(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(11 - i);
  pos.sort((a, b) => a - b);
  return combRank(pos, 12);
}
function slicePosSet(p) {
  const pos = combUnrank(p, 4, 12);
  const set = new Set(pos.map((x) => 11 - x));
  const slots = [];
  for (let i = 0; i < 12; i++) if (set.has(i)) slots.push(i);
  return slots;
}
// The order of the 4 slice edges, by their position order (0..11).
export const N_SLICE2 = 24;
export function slicePermGet(c) {
  const order = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) order.push(c.ep[i] - 8);
  return lehmerRank(order);
}
export const N_FRTOBR = 11880;
export function frtoBRGet(c) { return slicePosGet(c) * 24 + slicePermGet(c); }
function sliceState(pos, perm) {
  const slots = slicePosSet(pos);
  const order = lehmerUnrank(perm, 4);
  const ep = new Array(12);
  for (let k = 0; k < 4; k++) ep[slots[k]] = 8 + order[k];
  const nonSlice = [];
  for (let i = 0; i < 12; i++) if (!slots.includes(i)) nonSlice.push(i);
  for (let k = 0; k < 8; k++) ep[nonSlice[k]] = k;
  return ep;
}

// The first six corners, their positions among 8 and their order.
export const N_CP6 = 20160;
export function cornerPerm6Get(c) {
  const pos = [];
  const order = [];
  for (let i = 0; i < 8; i++) if (c.cp[i] < 6) { pos.push(i); order.push(c.cp[i]); }
  return combRank(pos, 8) * 720 + lehmerRank(order);
}
const NON_SLICE_POS = [0, 1, 2, 3, 4, 5, 6, 7];
export const N_EP6 = 20160;
export function edgePerm6Get(c) {
  const pos = [];
  const order = [];
  for (const i of NON_SLICE_POS) if (c.ep[i] < 6) { pos.push(i); order.push(c.ep[i]); }
  return combRank(pos, 8) * 720 + lehmerRank(order);
}
export const cornerParityGet = (c) => parityOf(c.cp);

// ---------------------------------------------------------------- tables
// A coordinate's move table: tab[s * 18 + m] = the coordinate after move m.
function buildMoveTable(size, setFn, getFn, moves) {
  const base = solvedCube();
  const tab = new Uint16Array(size * 18);
  const probe = { cp: null, co: null, ep: null, eo: null };
  for (let s = 0; s < size; s++) {
    setFn(probe, base, s);
    for (const m of moves) {
      tab[s * 18 + m] = getFn(applyMove(probe, m));
    }
  }
  return tab;
}

let TWIST_MOVE = null;
let FLIP_MOVE = null;
let SLICE_MOVE = null;
let SLICE_POS_MOVE = null;
let CP6_MOVE = null;
let EP6_MOVE = null;
let SLICE2_MOVE = null;
let P_FLIP = null;
let P_TWIST = null;
let P_CORNER = null;
let P_EDGE = null;

function buildAllTables() {
  TWIST_MOVE = buildMoveTable(N_TWIST, (c, _b, s) => {
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    c.co = twistSet(s);
  }, twistGet, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  FLIP_MOVE = buildMoveTable(N_FLIP, (c, _b, s) => {
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = flipSet(s);
  }, flipGet, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  SLICE_MOVE = buildMoveTable(N_FRTOBR, (c, _b, s) => {
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = sliceState((s / 24) | 0, s % 24);
  }, frtoBRGet, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  // Slice positions alone (495 states): the slice component of the FRtoBR
  // transition. The slice position a move produces does not depend on the
  // slice permutation, so the perm=0 row is representative.
  SLICE_POS_MOVE = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) SLICE_POS_MOVE[s * 18 + m] = (SLICE_MOVE[s * 24 * 18 + m] / 24) | 0;
  }
  CP6_MOVE = buildMoveTable(N_CP6, (c, _b, s) => {
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    const pos = combUnrank((s / 720) | 0, 6, 8);
    const order = lehmerUnrank(s % 720, 6);
    const cp = new Array(8);
    for (let k = 0; k < 6; k++) cp[pos[k]] = order[k];
    const left = [];
    for (let i = 0; i < 8; i++) if (!pos.includes(i)) left.push(i);
    for (let k = 0; k < 2; k++) cp[left[k]] = 6 + k;
    c.cp = cp;
  }, cornerPerm6Get, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  EP6_MOVE = buildMoveTable(N_EP6, (c, _b, s) => {
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const pos = combUnrank((s / 720) | 0, 6, 8);
    const order = lehmerUnrank(s % 720, 6);
    const ep = new Array(12).fill(6);
    for (let k = 0; k < 6; k++) ep[pos[k]] = order[k];
    const left = [];
    for (const i of NON_SLICE_POS) if (!pos.includes(i)) left.push(i);
    for (let k = 0; k < 2; k++) ep[left[k]] = 6 + k;
    for (let i = 8; i < 12; i++) ep[i] = i;
    c.ep = ep;
  }, edgePerm6Get, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  // Slice-permutation moves in the phase-2 move set only (U/D any power,
  // R/F/L/B half turns), built by walking frtoBR from state (pos=0, perm).
  SLICE2_MOVE = new Uint16Array(N_SLICE2 * 10);
  for (let s = 0; s < N_SLICE2; s++) {
    const probe = solvedCube();
    probe.ep = sliceState(0, s);
    for (let k = 0; k < 10; k++) {
      SLICE2_MOVE[s * 10 + k] = slicePermGet(applyMove(probe, MOVES2[k]));
    }
  }
  // Pruning tables: BFS from 0 over the move sets, 255 = unreached.
  P_FLIP = bfsPrune(N_FLIP * N_SLICE, FLIP_MOVE, SLICE_POS_MOVE);
  P_TWIST = bfsPrune(N_TWIST * N_SLICE, TWIST_MOVE, SLICE_POS_MOVE);
  P_CORNER = bfsPrune2(N_CP6 * N_SLICE2 * 2, CP6_MOVE, SLICE2_MOVE, true);
  P_EDGE = bfsPrune2(N_EP6 * N_SLICE2 * 2, EP6_MOVE, SLICE2_MOVE, false);
}

// Prune table over two coordinates and all 18 moves: index = a * sliceN + b.
function bfsPrune(size, tabA, tabB) {
  const sliceN = tabB.length / 18;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const a = (idx / sliceN) | 0;
    const b = idx % sliceN;
    const d = dist[idx];
    for (let m = 0; m < 18; m++) {
      const ni = tabA[a * 18 + m] * sliceN + tabB[b * 18 + m];
      if (dist[ni] < 0) {
        dist[ni] = d + 1;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

// Prune table over (perm6, slice2, parity) and the 10 phase-2 moves.
// A quarter turn flips corner parity, a half turn does not; the parity bit
// flips on every move whose power is not the half turn.
function bfsPrune2(size, tabP, tabS, isCorner) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  const sliceN = N_SLICE2;
  while (head < tail) {
    const idx = queue[head++];
    const parity = idx % 2;
    const s24 = ((idx / 2) | 0) % sliceN;
    const p = (idx / (2 * sliceN)) | 0;
    const d = dist[idx];
    for (let k = 0; k < 10; k++) {
      const m = MOVES2[k];
      const np = tabP[p * 18 + m];
      const ns = tabS[s24 * 10 + k];
      const npar = parity ^ (m % 3 === 1 ? 0 : 1);
      const ni = (np * sliceN + ns) * 2 + npar;
      if (dist[ni] < 0) {
        dist[ni] = d + 1;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

// Phase-2 move set: U/D any power, R/F/L/B half turns only.
export const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

let TABLES_READY = false;
export function initTables() {
  if (TABLES_READY) return;
  buildAllTables();
  TABLES_READY = true;
}

// ---------------------------------------------------------------- search
// Two-phase IDA* over counted nodes. Phase 1 (any of the 18 moves) reaches a
// state whose twist and flip are solved and whose slice edges sit in the
// middle layer; phase 2 (only U/D any power and R/F/L/B half turns) solves
// the rest. The search never reads the clock: every bound is a node count,
// so the result is a pure function of the input.
const NEXT1 = [];
const NEXT2 = [];
for (let last = -1; last < 6; last++) {
  const row1 = [];
  for (let face = 0; face < 6; face++) {
    if (face === last || face === last - 3) continue;
    for (let p = 0; p < 3; p++) row1.push(face * 3 + p);
  }
  NEXT1.push(row1);
  const row2 = [];
  for (const m of MOVES2) {
    const face = (m / 3) | 0;
    if (face === last || face === last - 3) continue;
    row2.push(m);
  }
  NEXT2.push(row2);
}

// Solve one cube. mode 'first' finds any solution up to maxTotal moves;
// mode 'improve' tries totals bestLen-1, bestLen-2, ... until the budget
// (a node count) is spent, and returns the shortest solution found, or null
// when nothing shorter than bestLen was found (the caller keeps its previous
// best in that case). 'first' returns null only when no solution at all was
// found before the budget ran out.
export function solveCube(cube, budget, maxTotal, mode, bestLen) {
  const path = [];
  let best = null;
  let bestLenNow = bestLen;
  let stop = false;

  const t0 = twistGet(cube);
  const f0 = flipGet(cube);
  const s0 = slicePosGet(cube);

  const startPhase2 = (d1, d2cap) => {
    let c = cube;
    for (let i = 0; i < d1; i++) c = applyMove(c, path[i]);
    const cp6 = cornerPerm6Get(c);
    const ep6 = edgePerm6Get(c);
    const s24 = slicePermGet(c);
    const par = cornerParityGet(c);
    // Phase 2 may not repeat the last face of the phase-1 path (the canonical
    // split: a phase-1 prefix ends with a non-phase-2 move, or is empty).
    const lastFace = d1 === 0 ? -1 : (path[d1 - 1] / 3) | 0;
    const h2 = Math.max(P_CORNER[(cp6 * N_SLICE2 + s24) * 2 + par], P_EDGE[(ep6 * N_SLICE2 + s24) * 2 + par]);
    const d2max = Math.min(d2cap, bestLenNow - d1 - 1);
    for (let d2 = h2; d2 <= d2max && !stop; d2++) {
      phase2(d1, 0, d2, cp6, ep6, s24, par, lastFace);
      if (best !== null && bestLenNow <= d1 + d2) return;
    }
  };

  const phase1 = (depth, togo, t, f, s, last) => {
    if (stop) return false;
    if (++budget.spent > budget.limit) { stop = true; return false; }
    const h1 = Math.max(P_FLIP[f * N_SLICE + s], P_TWIST[t * N_SLICE + s]);
    if (h1 > togo) return false;
    if (togo === 0) {
      // Canonical split: start phase 2 only when the phase-1 prefix is empty
      // or ends with a non-phase-2 move (a trailing phase-2 move belongs to
      // phase 2, so such a prefix would duplicate another split).
      if (h1 === 0 && (depth === 0 || !MOVES2.includes(path[depth - 1]))) {
        startPhase2(depth, maxTotal - depth);
        return best !== null && bestLenNow <= depth;
      }
      return false;
    }
    for (const m of NEXT1[last + 1]) {
      path[depth] = m;
      if (phase1(depth + 1, togo - 1, TWIST_MOVE[t * 18 + m], FLIP_MOVE[f * 18 + m], SLICE_POS_MOVE[s * 18 + m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  };

  // depth counts phase-2 moves already placed; the solution length on
  // success is d1 + depth.
  const phase2 = (d1, depth, togo, cp6, ep6, s24, par, last) => {
    if (stop) return false;
    if (++budget.spent > budget.limit) { stop = true; return false; }
    const h2 = Math.max(P_CORNER[(cp6 * N_SLICE2 + s24) * 2 + par], P_EDGE[(ep6 * N_SLICE2 + s24) * 2 + par]);
    if (h2 > togo) return false;
    if (togo === 0) {
      if (h2 === 0) {
        best = path.slice(0, d1 + depth);
        bestLenNow = d1 + depth;
        if (mode === 'first') stop = true;
        return true;
      }
      return false;
    }
    for (const m of NEXT2[last + 1]) {
      const k = MOVES2.indexOf(m);
      path[d1 + depth] = m;
      if (phase2(d1, depth + 1, togo - 1, CP6_MOVE[cp6 * 18 + m], EP6_MOVE[ep6 * 18 + m], SLICE2_MOVE[s24 * 10 + k], par ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  };

  if (mode === 'first') {
    for (let d1 = 0; d1 < bestLen && d1 <= 12 && !stop; d1++) {
      phase1(0, d1, t0, f0, s0, -1);
      if (best !== null) break;
    }
    return best;
  }
  // improve: totals bestLen-1, bestLen-2, ... until the budget is spent.
  for (let total = bestLen - 1; total >= 0 && !stop; total--) {
    for (let d1 = 0; d1 <= total && d1 <= 12 && !stop; d1++) {
      phase1(0, d1, t0, f0, s0, -1);
      if (best !== null && bestLenNow <= total) break;
    }
    if (best !== null) total = bestLenNow;
  }
  return best;
}

// ---------------------------------------------------------------- rotations & inversion
// The rotated cube, and the face map O(f): the face the old face f points to.
// The rotation is applied to the facelet string in two steps: the sticker at
// slot j moves to slot R(j), and colours are relabelled by the face map, so
// the result has standard centres again and the solver can read it. A move
// of face f on the rotated cube is a move of face O^-1(f) on the original.
function rotation(rot) {
  const normals = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = rot(normals[f]);
    faceMap[f] = normals.findIndex((m) => m[0] === n[0] && m[1] === n[1] && m[2] === n[2]);
  }
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) invFace[faceMap[f]] = f;
  // Slot permutation R: slot i moves to slot R(i).
  const R = new Int32Array(54);
  for (let i = 0; i < 54; i++) {
    const np = rot(FL_POS[i]);
    const nn = rot(FL_NOR[i]);
    R[i] = FL_INDEX.get(np.join(',') + '|' + nn.join(','));
  }
  const invR = new Int32Array(54);
  for (let i = 0; i < 54; i++) invR[R[i]] = i;
  return { rot, faceMap, invFace, R, invR };
}

export function rotateCube(c, o) {
  if (o.rot === null) return c;
  const s = faceletsOf(c);
  const t = new Array(54);
  for (let i = 0; i < 54; i++) t[i] = FACES[o.faceMap[FACES.indexOf(s[o.invR[i]])]];
  const f = cubeFromFacelets(t.join(''));
  if (f === null) throw new Error('rotation produced no cube');
  return f;
}

// A move on the rotated cube, as the same move on the original cube:
// conjugating by the rotation sends face f to O^-1(f), power unchanged
// (a rotation preserves clockwise-ness).
export function conjugateMove(m, o) {
  const face = (m / 3) | 0;
  return o.invFace[face] * 3 + (m % 3);
}
export function conjugateMoves(moves, o) {
  return moves.map((m) => conjugateMove(m, o));
}

// The three orthogonal orientations the search tries: the cube as-is, the
// cube turned so its F face is on top, and the cube turned so its R face is
// on top. (Turning F to the top is a -90 degree turn about the x axis;
// turning R to the top is a +90 degree turn about the z axis.)
const rotXneg = (p) => [p[0], p[2], -p[1]];
const rotZpos = (p) => [-p[1], p[0], p[2]];
export const ORIENTATIONS = [
  { rot: null, faceMap: [0, 1, 2, 3, 4, 5], invFace: [0, 1, 2, 3, 4, 5], R: null, invR: null },
  rotation(rotXneg),
  rotation(rotZpos),
];

// The inverse cube: undoing a solution of the inverse solves the cube.
// cp/co/ep/eo invert by swapping cubie and position and negating the
// orientation the cubie had at its position.
export function invertCube(c) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let pos = 0; pos < 8; pos++) {
    const j = c.cp[pos];
    cp[j] = pos;
    co[j] = (3 - c.co[pos]) % 3;
  }
  for (let pos = 0; pos < 12; pos++) {
    const j = c.ep[pos];
    ep[j] = pos;
    eo[j] = c.eo[pos];
  }
  return { cp, co, ep, eo };
}
export function invertMove(m) {
  return ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);
}
export function invertMoves(moves) {
  return moves.slice().reverse().map(invertMove);
}

// The six pass-B variants: { target, back } — solve `target(cube)` and map
// the solution back with `back`. Every variant is tried for every cube with
// the same node share; a variant only wins when it is strictly shorter.
const VARIANTS = [
  { target: (c) => c, back: (m) => m },
  { target: (c) => rotateCube(c, ORIENTATIONS[1]), back: (m) => conjugateMoves(m, ORIENTATIONS[1]) },
  { target: (c) => rotateCube(c, ORIENTATIONS[2]), back: (m) => conjugateMoves(m, ORIENTATIONS[2]) },
  { target: (c) => invertCube(c), back: (m) => invertMoves(m) },
  { target: (c) => invertCube(rotateCube(c, ORIENTATIONS[1])), back: (m) => invertMoves(conjugateMoves(m, ORIENTATIONS[1])) },
  { target: (c) => invertCube(rotateCube(c, ORIENTATIONS[2])), back: (m) => invertMoves(conjugateMoves(m, ORIENTATIONS[2])) },
];

// ---------------------------------------------------------------- entry
import { readdirSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const TOTAL_NODES = 575000000;
const MAX_TOTAL = 22;
const STAGE_A_CAP = 8000000;
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function solveOne(cube, budget) {
  // Pass A: a first solution (<=22 moves) for this cube alone.
  let sol = solveCube(cube, budget, MAX_TOTAL, 'first', MAX_TOTAL + 1);
  if (sol === null) {
    const retry = { spent: budget.spent, limit: budget.spent + 40000000 };
    sol = solveCube(cube, retry, 26, 'first', 27);
    budget.spent = retry.spent;
  }
  if (sol === null) return null;
  return sol;
}

function main() {
  initTables();
  const budget = { spent: 0, limit: TOTAL_NODES };
  const ids = readdirSync(INPUT_DIR).filter((d) => existsSync(join(INPUT_DIR, d, 'cube.txt'))).sort();
  const cubes = [];
  const sols = [];
  for (const id of ids) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error(`cube.txt of ${id} names no cube`);
    cubes.push(cube);
    sols.push(null);
  }
  // Pass A: secure 10/10 first (identity only).
  for (let i = 0; i < cubes.length; i++) {
    const sol = solveOne(cubes[i], budget);
    if (sol === null) throw new Error(`no solution found for ${ids[i]} in pass A`);
    sols[i] = sol;
  }
  // Pass B: one bounded attempt per (cube, variant), equal shares per cube:
  // the share is the remaining budget divided by the cubes still to come, so
  // unspent budget flows forward and no cube can starve the others.
  for (let i = 0; i < cubes.length; i++) {
    if (sols[i] === null) continue;
    const share = Math.floor((TOTAL_NODES - budget.spent) / (cubes.length - i));
    const part = Math.floor(share / VARIANTS.length);
    if (part <= 0) break;
    for (const v of VARIANTS) {
      if (budget.spent >= budget.limit) break;
      const target = v.target(cubes[i]);
      const attemptBudget = { spent: budget.spent, limit: budget.spent + part };
      const got = solveCube(target, attemptBudget, MAX_TOTAL, 'improve', sols[i].length);
      budget.spent = attemptBudget.spent;
      if (got !== null && got.length < sols[i].length) sols[i] = v.back(got);
    }
  }
  for (let i = 0; i < cubes.length; i++) {
    mkdirSync(join(OUTPUT_DIR, ids[i]), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, ids[i], 'solution.txt'), sols[i].map(moveName).join(' ') + '\n');
  }
}

main();
