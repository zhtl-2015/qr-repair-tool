'use strict';

const { buildDataPositions, buildFunctionMask, getBlockInfo, buildStreamMap } = require('./layout.js');
const { readFormat } = require('./format.js');
const { eclIndexFromBits } = require('./spec.js');

function popcount(x) {
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

function log2SumPow2(exponents) {
  if (!exponents.length) return 0;
  let max = -Infinity;
  for (const e of exponents) if (e > max) max = e;
  let sum = 0;
  for (const e of exponents) sum += Math.pow(2, e - max);
  return max + Math.log2(sum);
}

function sumForEcl(version, eclBits, streamMasks, totalCodewords) {
  const info = getBlockInfo(version, eclIndexFromBits(eclBits), totalCodewords);
  if (!info) return [];
  const map = buildStreamMap(info);
  const blocks = [];
  for (let b = 0; b < info.numBlocks; b++) blocks.push([]);

  for (let t = 0; t < totalCodewords; t++) {
    if (!streamMasks[t]) continue;
    const m = map[t];
    blocks[m.block].push({ pos: m.pos, k: popcount(streamMasks[t]) });
  }

  const exponents = [0]; // Stage 1: combined decode.
  const freeCounts = blocks.map(function (arr) { return Math.max(0, arr.length - info.eccLen); });
  const totalFree = freeCounts.reduce(function (a, b) { return a + b; }, 0);

  // Stage 2: progressive guesses of partially known erased codewords.
  const partialsByBlock = [];
  const allPartials = [];
  let stage2Possible = true;
  for (let b = 0; b < info.numBlocks; b++) {
    const partials = blocks[b]
      .filter(function (x) { return x.k > 0 && x.k < 8; })
      .sort(function (a, c) { return a.k - c.k || a.pos - c.pos; });
    partialsByBlock.push(partials);
    if (partials.length < freeCounts[b]) stage2Possible = false;
    for (const p of partials) allPartials.push({ block: b, pos: p.pos, k: p.k });
  }

  if (stage2Possible && allPartials.length > 0) {
    const base = [];
    for (let b = 0; b < info.numBlocks; b++) {
      for (let i = 0; i < freeCounts[b]; i++) base.push(partialsByBlock[b][i]);
    }
    const baseKeys = new Set(base.map(function (g) { return g.block + ':' + g.pos; }));
    const remaining = allPartials
      .filter(function (g) { return !baseKeys.has(g.block + ':' + g.pos); })
      .sort(function (a, c) { return a.k - c.k || a.block - c.block || a.pos - c.pos; });

    let bits = 0;
    if (base.length > 0) {
      for (const g of base) bits += g.k;
      exponents.push(bits);
    }
    for (const g of remaining) {
      bits += g.k;
      exponents.push(bits);
    }
  }

  // Stage 3: free-codeword enumeration, plus the unrestricted full-byte
  // fallback when the restricted candidate lists can fail.
  if (totalFree > 0) {
    let freeBits = 0;
    for (let b = 0; b < info.numBlocks; b++) {
      const sorted = blocks[b].slice().sort(function (a, c) { return a.k - c.k || a.pos - c.pos; });
      for (let i = 0; i < freeCounts[b]; i++) freeBits += sorted[i].k;
    }
    exponents.push(freeBits);
    if (freeBits < totalFree * 8) exponents.push(totalFree * 8);
  }

  return exponents;
}

/**
 * Worst-case search-work estimate. The returned `bits` means "about 2^bits
 * candidate combinations", including the sequential stages and, when format
 * bits are unreadable, the 8 masks for each possible ECL.
 */
function estimateQR(grid, damage, N, opts) {
  opts = opts || {};
  const version = (N - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40) return null;

  const fmt = readFormat(grid, N);
  const forceFormatBrute = opts.forceFormatBrute === true;
  let eclBitsList;
  let maskMultiplier;
  const formatBruteForced = !fmt.ok || forceFormatBrute;
  if (fmt.ok && !forceFormatBrute) {
    eclBitsList = [fmt.eclBits];
    maskMultiplier = 1;
  } else if (forceFormatBrute || opts.bruteForceFormat !== false) {
    eclBitsList = [0, 1, 2, 3];
    maskMultiplier = 8;
  } else {
    return { bits: 0, formatTrials: 0, formatBruteForced: false, unavailable: true };
  }

  const func = buildFunctionMask(version);
  const pos = buildDataPositions(version, func);
  const totalCodewords = Math.floor(pos.length / 8);
  const streamMasks = new Uint8Array(totalCodewords);
  for (let t = 0; t < totalCodewords; t++) {
    let mask = 0;
    for (let b = 0; b < 8; b++) {
      const rc = pos[t * 8 + b];
      if (damage && damage[rc[0] * N + rc[1]]) mask |= (1 << (7 - b));
    }
    streamMasks[t] = mask;
  }

  const perFormatLogs = [];
  for (const eclBits of eclBitsList) {
    const exponents = sumForEcl(version, eclBits, streamMasks, totalCodewords);
    const log = log2SumPow2(exponents) + Math.log2(maskMultiplier);
    perFormatLogs.push(log);
  }
  const log2Total = log2SumPow2(perFormatLogs);
  const bits = Math.ceil(log2Total);
  const totalCandidates = bits <= 1023 ? Math.pow(2, bits) : Infinity;
  return {
    bits,
    log2Candidates: log2Total,
    totalCandidates,
    formatTrials: eclBitsList.length * maskMultiplier,
    eclTrials: eclBitsList.length,
    maskTrials: maskMultiplier,
    formatBruteForced
  };
}

module.exports = { estimateQR };
