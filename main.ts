// Rubik's Cube two-phase solver, written from scratch for make.fun's
// rubiks-cube-solver-01 bounty. No code is copied from any existing solver:
// the cube geometry is derived here from a 3D facelet model, the move tables
// and pruning tables are generated at runtime, and the search is my own
// iterative-deepening two-phase IDA*.
//
// Cube model: cubie form {cp, co, ep, eo}.
//   cp[i] = cubie at corner position i, co[i] its orientation (0..2)
//   ep[i] = cubie at edge position i,   eo[i] its orientation (0..1)
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                   8 FR, 9 FL, 10 BL, 11 BR (8..11 are the middle-slice edges).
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
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CNK[n][k] = 0;
    else if (k === 0 || k === n) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}
// Rank of a sorted k-subset of {0..n-1} (combinadic: sum C(p_j, j+1)).
function combRank(pos, k) {
  let r = 0;
  for (let j = 0; j < k; j++) r += CNK[pos[j]][j + 1];
  return r;
}
// Inverse: the sorted k-subset of {0..n-1} with the given rank.
function combUnrank(rank, k, n) {
  const pos = new Array(k);
  for (let j = k - 1; j >= 0; j--) {
    let p = j;
    while (p + 1 < n && CNK[p + 1][j + 1] <= rank) p++;
    pos[j] = p;
    rank -= CNK[p][j + 1];
  }
  return pos;
}
// Lehmer code of a permutation of 0..k-1.
function lehmerRank(seq) {
  const k = seq.length;
  let r = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (seq[j] < seq[i]) smaller++;
    r += smaller * FACT[k - 1 - i];
  }
  return r;
}
function lehmerUnrank(rank, k) {
  const avail = [];
  for (let i = 0; i < k; i++) avail.push(i);
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const q = (rank / f) | 0;
    rank -= q * f;
    seq[i] = avail.splice(q, 1)[0];
  }
  return seq;
}

// ---------------------------------------------------------------- coordinates
// twist: base-3 number of co[0..6] (co[7] is forced by the sum rule).
export const N_TWIST = 2187;
export function twistGet(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(t) {
  const c = solvedCube();
  let s = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; s += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (s % 3)) % 3;
  return c;
}
// flip: base-2 number of eo[0..10] (eo[11] is forced by the parity rule).
export const N_FLIP = 2048;
export function flipGet(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(f) {
  const c = solvedCube();
  let s = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; s += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = (2 - (s % 2)) % 2;
  return c;
}
// slicePos: which 4 of the 12 edge positions hold slice edges (8..11): 495.
// Ranked from the far end, so the goal state (slice edges in the slice,
// positions 8..11) is 0: the pruning tables measure distance from index 0.
export const N_SLICE = 495;
export function slicePosGet(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(11 - i);
  pos.sort((a, b) => a - b);
  return combRank(pos, 4);
}
// slicePerm: the order of the 4 slice edges in their positions: 24.
export const N_SLICE2 = 24;
export function slicePermGet(c) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) seq.push(c.ep[i] - 8);
  return lehmerRank(seq);
}
// FRtoBR: slicePos * 24 + slicePerm: 11880.
export const N_FRTOBR = 11880;
export function frtoBRGet(c) { return slicePosGet(c) * 24 + slicePermGet(c); }
function sliceState(slicePos, slicePerm) {
  const c = solvedCube();
  const pos = combUnrank(slicePos, 4, 12).map((p) => 11 - p).sort((a, b) => a - b);
  const order = lehmerUnrank(slicePerm, 4);
  const restPos = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) restPos.push(i);
  for (let k = 0; k < 4; k++) c.ep[pos[k]] = 8 + order[k];
  for (let k = 0; k < 8; k++) c.ep[restPos[k]] = k;
  return c;
}
// cornerPerm6: positions of corners 0..5 among 8 (28) x their order (720).
export const N_CP6 = 20160;
export function cornerPerm6Get(c) {
  const pos = [];
  const seq = [];
  for (let i = 0; i < 8; i++) if (c.cp[i] < 6) { pos.push(i); seq.push(c.cp[i]); }
  return combRank(pos, 6) * 720 + lehmerRank(seq);
}
function cornerPerm6Set(v) {
  const c = solvedCube();
  const rank = (v / 720) | 0;
  const order = lehmerUnrank(v % 720, 6);
  const pos = combUnrank(rank, 6, 8);
  const rest = [];
  for (let i = 0; i < 8; i++) if (!pos.includes(i)) rest.push(i);
  let r = 0;
  for (let i = 0; i < 8; i++) {
    if (pos.includes(i)) c.cp[i] = order[pos.indexOf(i)];
    else c.cp[i] = 6 + r++;
  }
  return c;
}
// edgePerm6: positions of edges 0..5 among the 8 non-slice positions (28) x
// their order (720). Only defined while edges 0..5 avoid the slice.
export const N_EP6 = 20160;
const NON_SLICE_POS = [0, 1, 2, 3, 4, 5, 6, 7];
export function edgePerm6Get(c) {
  const pos = [];
  const seq = [];
  for (const i of NON_SLICE_POS) if (c.ep[i] < 6) { pos.push(NON_SLICE_POS.indexOf(i)); seq.push(c.ep[i]); }
  if (pos.length !== 6) return -1; // undefined while edges 0..5 sit in the slice
  return combRank(pos, 6) * 720 + lehmerRank(seq);
}
function edgePerm6Set(v) {
  const c = solvedCube();
  const rank = (v / 720) | 0;
  const order = lehmerUnrank(v % 720, 6);
  const pos = combUnrank(rank, 6, 8);
  const rest = [];
  for (let i = 0; i < 8; i++) if (!pos.includes(i)) rest.push(i);
  let r = 0;
  for (let i = 0; i < 8; i++) {
    const p = NON_SLICE_POS[i];
    if (pos.includes(i)) c.ep[p] = order[pos.indexOf(i)];
    else c.ep[p] = 6 + r++;
  }
  return c;
}
// Corner permutation parity (0 even, 1 odd).
export function parityGet(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- move tables
// table[i * 18 + m] = the coordinate after move m from coordinate i.
// `moves` lists the moves the table is built for (edgePerm6 is only defined
// under phase-2 moves, which keep edges 0..5 out of the slice).
function buildMoveTable(size, setFn, getFn, moves = ALL_MOVES) {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    const base = setFn(i);
    for (const m of moves) table[i * 18 + m] = getFn(applyMove(base, m));
  }
  return table;
}

const T = {};
export function initTables() {
  if (T.ready) return T;
  T.twist = buildMoveTable(N_TWIST, twistSet, twistGet);
  T.flip = buildMoveTable(N_FLIP, flipSet, flipGet);
  T.frtoBR = buildMoveTable(N_FRTOBR, (v) => sliceState((v / 24) | 0, v % 24), frtoBRGet);
  // Slice positions alone: the slice component of the FRtoBR transition.
  T.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = (T.frtoBR[s * 24 * 18 + m] / 24) | 0;
  }
  T.cp6 = buildMoveTable(N_CP6, cornerPerm6Set, cornerPerm6Get);
  T.ep6 = buildMoveTable(N_EP6, edgePerm6Set, edgePerm6Get, MOVES2);
  // Slice permutation within the slice (phase-2 moves only; other columns unused).
  T.slice2 = new Int32Array(N_SLICE2 * 18).fill(-1);
  for (let s = 0; s < N_SLICE2; s++) {
    const base = sliceState(0, s); // slice edges in the slice, permuted
    for (const m of MOVES2) T.slice2[s * 18 + m] = slicePermGet(applyMove(base, m));
  }
  // Pruning tables (BFS from solved, depths in moves).
  T.pFlip = pruningTable(N_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
    const f = (i / N_SLICE) | 0;
    const s = i % N_SLICE;
    return T.flip[f * 18 + m] * N_SLICE + T.slice[s * 18 + m];
  });
  T.pTwist = pruningTable(N_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
    const t = (i / N_SLICE) | 0;
    const s = i % N_SLICE;
    return T.twist[t * 18 + m] * N_SLICE + T.slice[s * 18 + m];
  });
  T.pCorner = pruningTable(N_CP6 * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const s = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / (2 * N_SLICE2)) | 0);
    return (T.cp6[c * 18 + m] * N_SLICE2 + T.slice2[s * 18 + m]) * 2 + (parity ^ (m % 3 === 1 ? 0 : 1));
  });
  T.pEdge = pruningTable(N_EP6 * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const s = ((i / 2) | 0) % N_SLICE2;
    const e = ((i / (2 * N_SLICE2)) | 0);
    return (T.ep6[e * 18 + m] * N_SLICE2 + T.slice2[s * 18 + m]) * 2 + (parity ^ (m % 3 === 1 ? 0 : 1));
  });
  T.ready = true;
  return T;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
export const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// Breadth-first distances from index 0 over `size` states.
function pruningTable(size, moves, next) {
  const table = new Int8Array(size).fill(-1);
  table[0] = 0;
  const queue = new Int32Array(size);
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let done = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === -1) {
        table[j] = d;
        queue[tail++] = j;
        if (++done === size) return table;
      }
    }
  }
  return table;
}

// ---------------------------------------------------------------- search
// Moves allowed after a move of face `last` (6 = start): never the same face
// twice running, and opposite faces only in the order U D, R L, F B, so each
// move sequence has one canonical spelling.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const a = [];
  const b = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) a.push(face * 3 + p);
    }
  }
  for (const m of MOVES2) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) b.push(m);
  }
  NEXT1.push(a);
  NEXT2.push(b);
}
const IS_P2 = new Uint8Array(18);
for (const m of MOVES2) IS_P2[m] = 1;

/**
 * Solve one cube. `budget` is a shared {limit, spent} node counter (nodes =
 * recursive search calls, counted, never the clock, so two runs agree byte
 * for byte). `mode` is 'first' (stage A: stop at the first solution of at
 * most maxTotal moves) or 'improve' (stage B: keep searching with the
 * remaining budget for shorter ones, trying total lengths bestLen-1,
 * bestLen-2, ... in turn). `bestLenIn` carries a known solution length in.
 * Returns {moves, nodes} with moves null only when no solution fit maxTotal.
 */
export function solveCube(cube, budget, maxTotal = 22, mode = 'first', bestLenIn = 0) {
  const T = initTables();
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const slice0 = slicePosGet(cube);
  const path = new Int8Array(64);
  let best = null;
  let bestLen = bestLenIn > 0 ? bestLenIn : maxTotal + 1;
  let stop = false;
  let firstOnly = mode === 'first';
  let d2cap = 1e9; // phase-2 depth cap for the total length being attempted

  const h1 = (flip, twist, slice) => {
    const a = T.pFlip[flip * N_SLICE + slice];
    const b = T.pTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const h2 = (cp6, ep6, s24, parity) => {
    const a = T.pCorner[(cp6 * N_SLICE2 + s24) * 2 + parity];
    const b = T.pEdge[(ep6 * N_SLICE2 + s24) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(d1, depth, togo, cp6, ep6, s24, parity, lastFace) {
    if (++budget.spent > budget.limit) { stop = true; return false; }
    const h = h2(cp6, ep6, s24, parity);
    if (h > togo) return false;
    if (togo === 0) return true;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[d1 + depth] = m;
      if (phase2(d1, depth + 1, togo - 1,
        T.cp6[cp6 * 18 + m], T.ep6[ep6 * 18 + m], T.slice2[s24 * 18 + m],
        parity ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path on the input cube for the phase-2 coordinates.
    let state = cube;
    for (let i = 0; i < d1; i++) state = applyMove(state, path[i]);
    const cp6 = cornerPerm6Get(state);
    const ep6 = edgePerm6Get(state);
    const s24 = slicePermGet(state);
    const parity = parityGet(state);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = h2(cp6, ep6, s24, parity);
    const d2max = Math.min(d2cap, bestLen - d1 - 1);
    for (let d2 = d2min; d2 <= d2max; d2++) {
      if (phase2(d1, 0, d2, cp6, ep6, s24, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, lastFace) {
    if (++budget.spent > budget.limit) { stop = true; return; }
    if (togo === 0) {
      if (h1(flip, twist, slice) === 0 && (depth === 0 || !IS_P2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (h1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  if (mode === 'first') {
    // Stage A: first solution (phase-1 depths ascending, phase-2 minimal).
    for (let d1 = 0; d1 < bestLen && d1 <= 12 && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  } else {
    // Stage B: try total lengths bestLen-1, bestLen-2, ... in turn. For each
    // total, every phase-1 depth up to 12 with phase 2 capped at the rest.
    // A phase-1 depth over 12 is never explored: its tree is unprunable
    // (the heuristic never exceeds 9) and astronomically large.
    for (let total = bestLen - 1; total >= 0 && !stop; total--) {
      for (let d1 = 0; d1 <= Math.min(12, total) && !stop; d1++) {
        d2cap = total - d1;
        phase1(0, d1, flip0, twist0, slice0, 6);
        if (best !== null && bestLen <= total) break; // found one at this total: go shorter
      }
      // If a shorter solution was found, the next total to try drops to it.
      if (best !== null) total = bestLen;
    }
  }
  return { moves: best, nodes: budget.spent };
}

// ---------------------------------------------------------------- entry point
// Node 22 runs `node /bot/main.ts`. Reads every instance under /input/<id>/
// (or MAKEFUN_INPUT_DIR), writes /output/<id>/solution.txt (or
// MAKEFUN_OUTPUT_DIR). One wall budget of 60 s for the whole set, so the
// search is budgeted by nodes counted, never by the clock: two executions
// write the same bytes.
//
// Pass 1 finds a first solution (at most 22 moves) for every cube, so no
// cube is left unanswered however hard the set is. Pass 2 spends the
// remaining node budget improving them, one cube at a time with a fair
// share of what is left. A cube whose first search somehow fails is
// retried with a larger allowance and a longer cap; a cube still unsolved
// gets an empty (valid-format, 0-point) answer rather than no file.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TOTAL_NODES = 300000000;
const MAX_TOTAL = 22;
const STAGE_A_CAP = 8000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const budget = { limit: TOTAL_NODES, spent: 0 };
function solveWithCap(cube, cap, maxTotal, mode, bestLenIn) {
  const b = { limit: Math.min(budget.spent + cap, budget.limit), spent: budget.spent };
  const r = solveCube(cube, b, maxTotal, mode, bestLenIn);
  budget.spent = b.spent;
  return r;
}

const ids = readdirSync(I).sort();
const cubes = [];
for (const id of ids) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  cubes.push({ id, cube });
}

const sols = [];
for (const { cube } of cubes) {
  let r = solveWithCap(cube, STAGE_A_CAP, MAX_TOTAL, 'first', 0);
  if (r.moves === null) r = solveWithCap(cube, 40000000, 26, 'first', 0);
  sols.push(r.moves);
}
for (let i = 0; i < cubes.length; i++) {
  if (sols[i] === null) continue;
  const left = cubes.length - i;
  const share = Math.floor((TOTAL_NODES - budget.spent) / left);
  if (share <= 0) break;
  const r = solveWithCap(cubes[i].cube, share, MAX_TOTAL, 'improve', sols[i].length);
  if (r.moves !== null && r.moves.length < sols[i].length) sols[i] = r.moves;
}
for (let i = 0; i < cubes.length; i++) {
  const moves = sols[i] ?? [];
  mkdirSync(join(O, cubes[i].id), { recursive: true });
  writeFileSync(join(O, cubes[i].id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
