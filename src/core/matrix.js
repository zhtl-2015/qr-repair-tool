'use strict';

const { ALIGNMENT_PATTERN_POSITIONS, eclIndexFromBits } = require('./spec.js');
const { writeFormat, writeVersionInfo } = require('./format.js');
const { buildFunctionMask, buildDataPositions, getBlockInfo, buildStreamMap } = require('./layout.js');

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return ((r + c) % 2) === 0;
    case 1: return (r % 2) === 0;
    case 2: return (c % 3) === 0;
    case 3: return ((r + c) % 3) === 0;
    case 4: return (((r >> 1) + Math.floor(c / 3)) % 2) === 0;
    case 5: return (((r * c) % 2) + ((r * c) % 3)) === 0;
    case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
    case 7: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
    default: return false;
  }
}

function drawFinder(g, N, fr, fc) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const bit = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
      g[(fr + r) * N + (fc + c)] = bit;
    }
  }
}

function writeFunctionPatterns(g, version, eclBits, mask) {
  const N = 17 + 4 * version;
  g.fill(0);

  drawFinder(g, N, 0, 0);
  drawFinder(g, N, 0, N - 7);
  drawFinder(g, N, N - 7, 0);

  for (let c = 0; c < 8; c++) g[7 * N + c] = 0;
  for (let r = 0; r < 8; r++) g[r * N + 7] = 0;
  for (let c = N - 8; c < N; c++) g[7 * N + c] = 0;
  for (let r = 0; r < 8; r++) g[r * N + (N - 8)] = 0;
  for (let c = 0; c < 8; c++) g[(N - 8) * N + c] = 0;
  for (let r = N - 8; r < N; r++) g[r * N + 7] = 0;

  for (let i = 8; i < N - 8; i++) {
    const bit = (i % 2 === 0) ? 1 : 0;
    g[6 * N + i] = bit;
    g[i * N + 6] = bit;
  }

  const centers = ALIGNMENT_PATTERN_POSITIONS[version - 1];
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr === 6 && cc === 6) || (cr === 6 && cc === N - 7) || (cr === N - 7 && cc === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const bit = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0)) ? 1 : 0;
          g[(cr + dr) * N + (cc + dc)] = bit;
        }
      }
    }
  }

  g[(4 * version + 9) * N + 8] = 1;
  writeFormat(g, N, eclBits, mask);
  if (version >= 7) writeVersionInfo(g, version, N);
}

function maskPenalty(g, N) {
  let penalty = 0;

  // N1: runs of at least five same-colour modules.
  for (let r = 0; r < N; r++) {
    let run = 1;
    for (let c = 1; c < N; c++) {
      if (g[r * N + c] === g[r * N + c - 1]) run++;
      else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < N; c++) {
    let run = 1;
    for (let r = 1; r < N; r++) {
      if (g[r * N + c] === g[(r - 1) * N + c]) run++;
      else { if (run >= 5) penalty += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }

  // N2: 2x2 same-colour blocks.
  for (let r = 0; r < N - 1; r++) {
    for (let c = 0; c < N - 1; c++) {
      const v = g[r * N + c];
      if (v === g[r * N + c + 1] && v === g[(r + 1) * N + c] && v === g[(r + 1) * N + c + 1]) penalty += 3;
    }
  }

  // N3: finder-like 1:1:3:1:1 pattern with a four-module light run.
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c <= N - 11; c++) {
      let m1 = true;
      let m2 = true;
      for (let k = 0; k < 11; k++) {
        const v = g[r * N + c + k];
        if (v !== p1[k]) m1 = false;
        if (v !== p2[k]) m2 = false;
      }
      if (m1) penalty += 40;
      if (m2) penalty += 40;
    }
  }
  for (let c = 0; c < N; c++) {
    for (let r = 0; r <= N - 11; r++) {
      let m1 = true;
      let m2 = true;
      for (let k = 0; k < 11; k++) {
        const v = g[(r + k) * N + c];
        if (v !== p1[k]) m1 = false;
        if (v !== p2[k]) m2 = false;
      }
      if (m1) penalty += 40;
      if (m2) penalty += 40;
    }
  }

  // N4: balance of dark and light modules.
  let dark = 0;
  for (let i = 0; i < g.length; i++) dark += g[i];
  const percent = dark * 100 / (N * N);
  penalty += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return penalty;
}

function regenerateMatrix(version, eclBits, mask, fullBlocks) {
  const N = 17 + 4 * version;
  const func = buildFunctionMask(version);
  const pos = buildDataPositions(version, func);
  const total = Math.floor(pos.length / 8);
  const info = getBlockInfo(version, eclIndexFromBits(eclBits), total);
  if (!info) return null;

  const map = buildStreamMap(info);
  const g = new Uint8Array(N * N);
  writeFunctionPatterns(g, version, eclBits, mask);

  for (let t = 0; t < total; t++) {
    const m = map[t];
    const byte = fullBlocks[m.block][m.pos];
    for (let b = 0; b < 8; b++) {
      const rc = pos[t * 8 + b];
      const bit = (byte >> (7 - b)) & 1;
      g[rc[0] * N + rc[1]] = bit ^ (maskBit(mask, rc[0], rc[1]) ? 1 : 0);
    }
  }
  return g;
}

function evaluateMasks(version, eclBits, fullBlocks) {
  const N = 17 + 4 * version;
  const scores = [];
  let bestMask = 0;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const g = regenerateMatrix(version, eclBits, m, fullBlocks);
    const s = maskPenalty(g, N);
    scores.push(s);
    if (s < bestScore) {
      bestScore = s;
      bestMask = m;
    }
  }
  return { bestMask, bestScore, scores };
}

module.exports = {
  maskBit,
  writeFunctionPatterns,
  maskPenalty,
  regenerateMatrix,
  evaluateMasks
};
