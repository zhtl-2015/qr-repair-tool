'use strict';

const { ECC_CODEWORDS_PER_BLOCK, NUM_BLOCKS, ALIGNMENT_PATTERN_POSITIONS } = require('./spec.js');

// A 1 marks a function-pattern module, i.e. a module that does not carry
// payload or ECC bits.
function buildFunctionMask(version) {
  const N = 17 + 4 * version;
  const f = new Uint8Array(N * N);
  function set(r, c) {
    if (r >= 0 && r < N && c >= 0 && c < N) f[r * N + c] = 1;
  }

  const corners = [[0, 0], [0, N - 7], [N - 7, 0]];
  for (const [br, bc] of corners) {
    for (let r = br - 1; r <= br + 7; r++) {
      for (let c = bc - 1; c <= bc + 7; c++) set(r, c);
    }
  }

  for (let i = 0; i < N; i++) {
    set(6, i);
    set(i, 6);
  }

  const centers = ALIGNMENT_PATTERN_POSITIONS[version - 1];
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === N - 7) || (r === N - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc);
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    set(8, i);
    set(i, 8);
  }
  for (let i = 0; i < 8; i++) {
    set(8, N - 1 - i);
    set(N - 1 - i, 8);
  }
  set(4 * version + 9, 8); // dark module

  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = i % 3;
      set(a, N - 11 + b);
      set(N - 11 + b, a);
    }
  }
  return f;
}

// Returns data-module coordinates in placement order. Each codeword consumes
// eight consecutive entries.
function buildDataPositions(version, funcMask) {
  const N = 17 + 4 * version;
  const pos = [];
  let upward = true;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < N; vert++) {
      const r = upward ? (N - 1 - vert) : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!funcMask[r * N + c]) pos.push([r, c]);
      }
    }
    upward = !upward;
  }
  return pos;
}

function getBlockInfo(version, ecl, totalCodewords) {
  const v = version - 1;
  const eccLen = ECC_CODEWORDS_PER_BLOCK[ecl][v];
  const numBlocks = NUM_BLOCKS[ecl][v];
  const totalEcc = eccLen * numBlocks;
  const totalData = totalCodewords - totalEcc;
  if (totalData < 0) return null;

  const shortBlockLen = Math.floor(totalCodewords / numBlocks);
  const numShort = numBlocks - (totalCodewords % numBlocks);
  const datLens = [];
  for (let b = 0; b < numBlocks; b++) {
    datLens.push(shortBlockLen - eccLen + (b < numShort ? 0 : 1));
  }
  return {
    version,
    ecl,
    numBlocks,
    eccLen,
    totalCodewords,
    totalData,
    datLens,
    maxDatLen: Math.max.apply(null, datLens)
  };
}

// Maps the interleaved QR bitstream index to (block, position-in-block).
function buildStreamMap(info) {
  const map = new Array(info.totalCodewords);
  let t = 0;
  for (let i = 0; i < info.maxDatLen; i++) {
    for (let b = 0; b < info.numBlocks; b++) {
      if (i < info.datLens[b]) map[t++] = { block: b, pos: i, kind: 'data' };
    }
  }
  for (let i = 0; i < info.eccLen; i++) {
    for (let b = 0; b < info.numBlocks; b++) {
      map[t++] = { block: b, pos: info.datLens[b] + i, kind: 'ecc' };
    }
  }
  return map;
}

module.exports = {
  buildFunctionMask,
  buildDataPositions,
  getBlockInfo,
  buildStreamMap
};
