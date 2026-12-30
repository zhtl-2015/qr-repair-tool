'use strict';

const { EXP, LOG, mul, inv } = require('./gf256.js');

function syndromes(codeword, nsym) {
  const n = codeword.length;
  const S = new Uint8Array(nsym);
  for (let i = 0; i < nsym; i++) {
    let s = 0;
    const root = EXP[i % 255];
    let rp = 1;
    for (let j = 0; j < n; j++) {
      s ^= mul(codeword[n - 1 - j], rp);
      rp = mul(rp, root);
    }
    S[i] = s;
  }
  return S;
}

function solveLinear(A, b, n) {
  if (n === 0) return [];
  const M = [];
  for (let i = 0; i < n; i++) M.push(A[i].slice().concat([b[i]]));
  for (let col = 0; col < n; col++) {
    let piv = col;
    while (piv < n && M[piv][col] === 0) piv++;
    if (piv === n) return null;
    if (piv !== col) {
      const tmp = M[col];
      M[col] = M[piv];
      M[piv] = tmp;
    }
    const iv = inv(M[col][col]);
    for (let j = col; j <= n; j++) M[col][j] = mul(M[col][j], iv);
    for (let r = 0; r < n; r++) {
      if (r === col || M[r][col] === 0) continue;
      const f = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] ^= mul(f, M[col][j]);
    }
  }
  const x = new Array(n);
  for (let i = 0; i < n; i++) x[i] = M[i][n];
  return x;
}

function invertMatrix(A) {
  const n = A.length;
  if (n === 0) return [];
  const M = [];
  for (let i = 0; i < n; i++) {
    const row = A[i].slice();
    for (let j = 0; j < n; j++) row.push(i === j ? 1 : 0);
    M.push(row);
  }
  for (let col = 0; col < n; col++) {
    let piv = col;
    while (piv < n && M[piv][col] === 0) piv++;
    if (piv === n) return null;
    if (piv !== col) {
      const tmp = M[col];
      M[col] = M[piv];
      M[piv] = tmp;
    }
    const iv = inv(M[col][col]);
    for (let j = 0; j < 2 * n; j++) M[col][j] = mul(M[col][j], iv);
    for (let r = 0; r < n; r++) {
      if (r === col || M[r][col] === 0) continue;
      const f = M[r][col];
      for (let j = 0; j < 2 * n; j++) M[r][j] ^= mul(f, M[col][j]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) out.push(M[i].slice(n));
  return out;
}

function matVec(M, v) {
  const out = new Array(M.length);
  for (let i = 0; i < M.length; i++) {
    let s = 0;
    const row = M[i];
    for (let j = 0; j < v.length; j++) if (row[j] && v[j]) s ^= mul(row[j], v[j]);
    out[i] = s;
  }
  return out;
}

// Locator polynomial prod(1 + X_j x) for a list of codeword positions.
// Coefficients are low-to-high.
function locatorFromPositions(positions, n) {
  let poly = [1];
  for (const p of positions) {
    const X = EXP[(n - 1 - p) % 255];
    const next = new Array(poly.length + 1).fill(0);
    for (let i = 0; i < poly.length; i++) {
      next[i] ^= poly[i];
      next[i + 1] ^= mul(poly[i], X);
    }
    poly = next;
  }
  return poly;
}

function evaluatePolynomial(poly, x) {
  let r = 0;
  for (let i = poly.length - 1; i >= 0; i--) r = mul(r, x) ^ poly[i];
  return r;
}

// Berlekamp-Massey. Returns C(x)=1+C1*x+... such that
// s[n] + C1*s[n-1] + ... + CL*s[n-L] = 0 for n >= L.
function berlekampMassey(sequence) {
  let C = [1];
  let B = [1];
  let L = 0;
  let m = 1;
  let b = 1;

  for (let n = 0; n < sequence.length; n++) {
    let d = sequence[n];
    for (let i = 1; i <= L; i++) d ^= mul(C[i], sequence[n - i]);
    if (d === 0) {
      m++;
      continue;
    }
    const T = C.slice();
    const coef = mul(d, inv(b));
    if (C.length < B.length + m) C.length = B.length + m;
    for (let i = 0; i < B.length; i++) C[i + m] ^= mul(coef, B[i]);
    if (2 * L <= n) {
      L = n + 1 - L;
      B = T;
      b = d;
      m = 1;
    } else {
      m++;
    }
  }
  return C.slice(0, L + 1);
}

function normalizePositions(positions, n) {
  const seen = new Set();
  const out = [];
  for (const p of positions || []) {
    if (!Number.isInteger(p) || p < 0 || p >= n) return null;
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

/**
 * Decode one RS block with both known erasures and unknown errors.
 *
 * Erasures are positions whose values are unknown but known to be damaged.
 * Unknown errors are wrong values at positions not in `erasures`. Standard RS
 * can handle them under 2 * unknownErrors + erasures <= nsym.
 *
 * @returns {{ok:true, codeword:number[], unknownCount:number,
 *            unknownPositions:number[], erasureCount:number}|{ok:false,reason:string,...}}
 */
function decodeBlock(block, erasuresInput, nsym) {
  const n = block.length;
  const erasures = normalizePositions(erasuresInput, n);
  if (!erasures) return { ok: false, reason: '擦除位置非法' };
  const e = erasures.length;
  if (e > nsym) return { ok: false, reason: '擦除数超过该块 ECC 容量' };

  const temp = Array.from(block);
  for (const p of erasures) temp[p] = 0;
  const S = syndromes(temp, nsym);

  // Remove the known-erasure contribution from the syndrome sequence.
  const E = locatorFromPositions(erasures, n);
  const T = [];
  for (let nn = e; nn < nsym; nn++) {
    let v = 0;
    for (let k = 0; k < E.length; k++) v ^= mul(E[k], S[nn - k]);
    T.push(v);
  }

  const C = berlekampMassey(T);
  const unknownCount = C.length - 1;
  if (unknownCount > Math.floor((nsym - e) / 2)) {
    return { ok: false, reason: '未知错误数量超过该块剩余纠错能力', unknownCount, erasureCount: e };
  }

  const unknownPositions = [];
  for (let p = 0; p < n; p++) {
    if (erasures.includes(p)) continue;
    const X = EXP[(n - 1 - p) % 255];
    const invX = inv(X);
    if (evaluatePolynomial(C, invX) === 0) unknownPositions.push(p);
  }
  if (unknownPositions.length !== unknownCount) {
    return {
      ok: false,
      reason: '未知错误定位失败',
      unknownCount,
      unknownPositions,
      erasureCount: e
    };
  }

  const all = erasures.concat(unknownPositions);
  if (all.length > nsym) {
    return { ok: false, reason: '错误与擦除总数超过该块 ECC 容量', erasureCount: e, unknownCount };
  }

  // Zero every known-corrupt position and solve for the true codeword values.
  const zeroed = Array.from(block);
  for (const p of all) zeroed[p] = 0;
  const S2 = syndromes(zeroed, nsym);

  const A = [];
  for (let i = 0; i < all.length; i++) {
    const row = new Array(all.length);
    for (let j = 0; j < all.length; j++) {
      row[j] = EXP[(i * (n - 1 - all[j])) % 255];
    }
    A.push(row);
  }
  const b = Array.from(S2.slice(0, all.length));
  const x = solveLinear(A, b, all.length);
  if (!x) return { ok: false, reason: '错误/擦除线性方程奇异', erasureCount: e, unknownCount };

  const cw = zeroed.slice();
  for (let i = 0; i < all.length; i++) cw[all[i]] = x[i];

  const S3 = syndromes(cw, nsym);
  for (let i = 0; i < nsym; i++) {
    if (S3[i] !== 0) {
      return { ok: false, reason: '校验不一致', erasureCount: e, unknownCount };
    }
  }

  return {
    ok: true,
    codeword: cw,
    erasureCount: e,
    unknownCount,
    unknownPositions
  };
}

function decodeBlockWithErasures(block, erasures, nsym) {
  return decodeBlock(block, erasures, nsym);
}

function generatorPolynomial(nsym) {
  // Coefficients high-to-low; starts with 1.
  let g = [1];
  for (let i = 0; i < nsym; i++) {
    const r = EXP[i % 255];
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= mul(g[j], r);
    }
    g = next;
  }
  return g;
}

function encodeBlock(data, nsym) {
  const g = generatorPolynomial(nsym);
  const work = Array.from(data).concat(new Array(nsym).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = work[i];
    if (coef === 0) continue;
    for (let j = 0; j < g.length; j++) work[i + j] ^= mul(coef, g[j]);
  }
  return Array.from(data).concat(work.slice(data.length));
}

function prepareEnum(block, erasures, freeCount, nsym) {
  const n = block.length;
  const F = erasures.slice(0, freeCount);
  const Ep = erasures.slice(freeCount);
  if (Ep.length !== nsym) return null;

  const A = [];
  for (let i = 0; i < nsym; i++) {
    const row = new Array(nsym);
    for (let j = 0; j < nsym; j++) {
      const p = Ep[j];
      row[j] = EXP[(i * (n - 1 - p)) % 255];
    }
    A.push(row);
  }
  const invA = invertMatrix(A);
  if (!invA) return null;

  const temp = block.slice();
  for (let i = 0; i < erasures.length; i++) temp[erasures[i]] = 0;
  const S = syndromes(temp, nsym);
  const baseE = matVec(invA, Array.from(S));
  const fullBase = temp.slice();
  for (let i = 0; i < Ep.length; i++) fullBase[Ep[i]] = baseE[i];

  const coeffs = [];
  for (let fi = 0; fi < F.length; fi++) {
    const fp = F[fi];
    const v = new Array(nsym);
    for (let i = 0; i < nsym; i++) v[i] = EXP[(i * (n - 1 - fp)) % 255];
    const cv = matVec(invA, v);
    const coeff = new Uint8Array(n);
    coeff[fp] = 1;
    for (let i = 0; i < Ep.length; i++) coeff[Ep[i]] = cv[i];
    coeffs.push(coeff);
  }

  const k = n - nsym;
  const dataBase = new Uint8Array(k);
  for (let d = 0; d < k; d++) dataBase[d] = fullBase[d];
  const dataCoeff = coeffs.map(function (c) {
    const a = new Uint8Array(k);
    for (let d = 0; d < k; d++) a[d] = c[d];
    return a;
  });
  return {
    fullBase,
    coeffs,
    dataBase,
    dataCoeff,
    freePositions: F,
    erasuresRest: Ep
  };
}

module.exports = {
  syndromes,
  solveLinear,
  invertMatrix,
  locatorFromPositions,
  evaluatePolynomial,
  berlekampMassey,
  decodeBlock,
  decodeBlockWithErasures,
  generatorPolynomial,
  encodeBlock,
  prepareEnum
};
