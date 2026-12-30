'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const QRCore = require('../src/core');
const { encode } = require('../tools/qr-encoder.js');

function emptyDamage(size) {
  return new Uint8Array(size * size);
}

function codewordsForBlock(version, eclIndex, block) {
  const total = Math.floor(QRCore.buildDataPositions(version, QRCore.buildFunctionMask(version)).length / 8);
  const info = QRCore.getBlockInfo(version, eclIndex, total);
  const map = QRCore.buildStreamMap(info);
  const out = [];
  for (let t = 0; t < total; t++) if (map[t].block === block) out.push(t);
  return { total, info, map, streamIndices: out };
}

function markCodeword(damage, N, positions, t) {
  for (let b = 0; b < 8; b++) {
    const [r, c] = positions[t * 8 + b];
    damage[r * N + c] = 1;
  }
}

test('generated QR decodes cleanly across versions and ECC levels', function () {
  const cases = [
    [1, 'H', 'hi'],
    [5, 'M', 'hello QR 5'],
    [10, 'Q', 'hello QR 10'],
    [20, 'H', 'hello QR 20'],
    [40, 'L', 'hello QR 40']
  ];
  for (const [version, ecl, text] of cases) {
    const q = encode(text, { version, ecl });
    const res = QRCore.decodeQR(q.grid, emptyDamage(q.size), q.size, { inferPadding: true });
    assert.equal(res.ok, true, 'v' + version + ' ' + ecl + ': ' + res.message);
    assert.equal(res.text, text);
    assert.equal(res.totalUnknownErrors, 0);
  }
});

test('the checked-in damaged fixture decodes with a known damage map', function () {
  const file = path.join(__dirname, 'fixtures', 'v5-m-center-damage.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  const grid = new Uint8Array(meta.size * meta.size);
  const damage = emptyDamage(meta.size);
  for (let r = 0; r < meta.size; r++) {
    for (let c = 0; c < meta.size; c++) grid[r * meta.size + c] = meta.modules[r][c] === '1' ? 1 : 0;
  }
  for (const [r, c] of meta.knownDamage) damage[r * meta.size + c] = 1;

  const res = QRCore.decodeQR(grid, damage, meta.size, { inferPadding: true });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, meta.text);
});

test('a fixture with both known and unknown damage uses combined decoding', function () {
  const file = path.join(__dirname, 'fixtures', 'v5-h-combined-damage.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  const grid = new Uint8Array(meta.size * meta.size);
  const damage = emptyDamage(meta.size);
  for (let r = 0; r < meta.size; r++) {
    for (let c = 0; c < meta.size; c++) grid[r * meta.size + c] = meta.modules[r][c] === '1' ? 1 : 0;
  }
  // Only knownDamage is given to the decoder. unknownDamage stays unmarked.
  for (const [r, c] of meta.knownDamage) damage[r * meta.size + c] = 1;

  const res = QRCore.decodeQR(grid, damage, meta.size, { inferPadding: true });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, meta.text);
  assert.equal(res.maskMatch, true);
  assert.ok(res.totalUnknownErrors > 0);
});

test('a valid QR using a forced non-optimal mask still decodes but does not match the mask heuristic', function () {
  const q = encode('forced mask test', { version: 5, ecl: 'H', mask: 4 });
  const res = QRCore.decodeQR(q.grid, emptyDamage(q.size), q.size, { inferPadding: true });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, 'forced mask test');
  assert.notEqual(res.maskEvaluation.bestMask, q.mask);
  assert.equal(res.maskMatch, false);
});

test('enumeration recovers one free codeword beyond ECC capacity', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const damage = emptyDamage(q.size);

  // 18 erasures in a block with 17 ECC codewords => exactly one free codeword.
  for (let t = 0; t < block.info.eccLen + 1; t++) markCodeword(damage, q.size, positions, block.streamIndices[t]);

  const events = [];
  const res = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    onProgress: function (p) {
      if (p.done) events.push({ stage: p.stage, label: p.label, failed: p.failed });
    }
  });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, 'hi');
  assert.equal(res.totalFree, 1);
  assert.equal(res.freeCounts[0], 1);
  assert.equal(res.searchCandidates, 256);
  assert.match(res.searchStageLabel, /自由码字枚举/);
  assert.equal(events[events.length - 1].failed, false);
});

test('estimateQR reports worst-case work as a power of two', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const clean = emptyDamage(q.size);
  const estimateClean = QRCore.estimateQR(q.grid, clean, q.size, { bruteForceFormat: false });
  assert.equal(estimateClean.bits, 0);
  assert.equal(estimateClean.formatTrials, 1);

  const damage = emptyDamage(q.size);
  for (let t = 0; t < block.info.eccLen + 1; t++) {
    markCodeword(damage, q.size, positions, block.streamIndices[t]);
  }
  const estimateFree = QRCore.estimateQR(q.grid, damage, q.size, { bruteForceFormat: false });
  assert.ok(estimateFree.bits >= 8);
  assert.ok(estimateFree.totalCandidates >= 256);
  assert.equal(estimateFree.formatTrials, 1);
});

test('staged solver guesses only the unknown bit of a partial free codeword', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const damage = emptyDamage(q.size);
  const freeBitCount = 18;

  // 17 full codeword erasures + one single-bit erasure = 18 erasures.
  // Block ECC is 17, so there is one free codeword, but it only has one
  // unknown bit. Stage 2 should try two candidates, not 256.
  for (let i = 0; i < freeBitCount - 1; i++) {
    markCodeword(damage, q.size, positions, block.streamIndices[i]);
  }
  const partialT = block.streamIndices[freeBitCount - 1];
  const [r, c] = positions[partialT * 8];
  damage[r * q.size + c] = 1;

  const events = [];
  const res = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    onProgress: function (p) {
      if (p.done) events.push({
        stage: p.stage,
        label: p.label,
        failed: p.failed,
        percent: p.percent,
        reason: p.reason
      });
    }
  });

  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, 'hi');
  assert.equal(res.searchStage, 2);
  assert.match(res.searchStageLabel, /部分位猜测/);
  assert.equal(res.searchCandidates, 2);
  assert.equal(res.searchBits, 1);
  assert.ok(events.length >= 2);
  assert.equal(events[0].failed, true);
  assert.equal(events[events.length - 1].failed, false);
  assert.equal(events[events.length - 1].percent, 100);
});

test('hybrid search guesses partial bits and lets RS solve the remaining full erasures', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const damage = emptyDamage(q.size);

  // 19 erasures with 17 ECC => 2 free symbols. Only one free candidate is
  // partial (1 bit), so Stage 2 cannot cover both; Stage 3 should try
  // 2 * 256 candidates instead of 256 * 256.
  for (let i = 0; i < 18; i++) {
    markCodeword(damage, q.size, positions, block.streamIndices[i]);
  }
  const partialT = block.streamIndices[18];
  const [r, c] = positions[partialT * 8];
  damage[r * q.size + c] = 1;

  let streamed = 0;
  const res = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    onCandidate: function () { streamed++; }
  });
  assert.equal(res.ok, true, res.message);
  assert.equal(streamed, res.solutions);
  // Two free symbols create more than one valid codeword in this artificial
  // case. The original payload is preferred because its mask matches.
  assert.equal(res.text, 'hi');
  assert.equal(res.maskMatch, true);
  assert.match(res.searchStageLabel, /自由码字枚举/);
  assert.equal(res.searchBits, 9);
  assert.equal(res.searchCandidates, 512);
});

test('exhaustive search continues past an early successful stage', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const damage = emptyDamage(q.size);
  for (let i = 0; i < 18; i++) {
    markCodeword(damage, q.size, positions, block.streamIndices[i]);
  }
  const partialT = block.streamIndices[18];
  const [r, c] = positions[partialT * 8];
  damage[r * q.size + c] = 1;

  const firstOnly = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    exhaustive: false
  });
  const allStages = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    exhaustive: true
  });
  assert.equal(firstOnly.ok, true, firstOnly.message);
  assert.equal(allStages.ok, true, allStages.message);
  assert.ok(allStages.solutionList.length > firstOnly.solutionList.length);
  assert.match(allStages.searchStageLabel, /全部阶段/);
  assert.ok(allStages.solutionList.some(function (s) { return s.text === 'hi'; }));
  const texts = allStages.solutionList.map(function (s) { return s.text; });
  assert.equal(new Set(texts).size, texts.length);
});

test('restricted candidates fall back to full-byte search when an unmarked bit is wrong', function () {
  const q = encode('hi', { version: 1, ecl: 'H' });
  const block = codewordsForBlock(1, 3, 0);
  const positions = QRCore.buildDataPositions(1, QRCore.buildFunctionMask(1));
  const damage = emptyDamage(q.size);
  const freeBitCount = 18;
  const grid = Uint8Array.from(q.grid);

  for (let i = 0; i < freeBitCount - 1; i++) {
    markCodeword(damage, q.size, positions, block.streamIndices[i]);
  }
  const partialT = block.streamIndices[freeBitCount - 1];
  const first = positions[partialT * 8];
  const second = positions[partialT * 8 + 1];
  damage[first[0] * q.size + first[1]] = 1;

  // The second bit is damaged but deliberately left unmarked. It is now a
  // wrong "known" bit, so the 2^k candidate list cannot contain the true
  // value. The conservative 256-value fallback must still recover it.
  grid[second[0] * q.size + second[1]] ^= 1;

  const res = QRCore.decodeQR(grid, damage, q.size, { inferPadding: false });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, 'hi');
  assert.match(res.searchStageLabel, /整字节回退/);
  assert.equal(res.searchBits, 8);
  assert.equal(res.searchCandidates, 256);
});

test('combined errors+erasures corrects unmarked damaged codewords', function () {
  const version = 5;
  const ecl = 'H';
  const eclIndex = 3;
  const text = 'combined errors and erasures';
  const q = encode(text, { version, ecl, mask: 4 });
  const N = q.size;
  const positions = QRCore.buildDataPositions(version, QRCore.buildFunctionMask(version));
  const block = codewordsForBlock(version, eclIndex, 0);

  const eccLen = block.info.eccLen;
  const unknownCount = 5;
  const knownErasures = eccLen - 2 * unknownCount;
  assert.ok(knownErasures >= 0);

  const damage = emptyDamage(N);
  for (let i = 0; i < knownErasures; i++) {
    markCodeword(damage, N, positions, block.streamIndices[i]);
  }

  const fullBlocks = q.fullBlocks.map(function (b) { return b.slice(); });
  for (let i = knownErasures; i < knownErasures + unknownCount; i++) {
    const t = block.streamIndices[i];
    fullBlocks[block.map[t].block][block.map[t].pos] ^= 0x5a;
  }
  const grid = QRCore.regenerateMatrix(version, q.eclBits, q.mask, fullBlocks);

  const res = QRCore.decodeQR(grid, damage, N, { inferPadding: false });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, text);
  assert.equal(res.totalUnknownErrors, unknownCount);
});

test('unknown errors alone are corrected by ECC', function () {
  const version = 5;
  const ecl = 'M';
  const eclIndex = 1;
  const text = 'unmarked damage';
  const q = encode(text, { version, ecl, mask: 1 });
  const N = q.size;
  const block = codewordsForBlock(version, eclIndex, 0);
  const count = Math.floor(block.info.eccLen / 2);

  const fullBlocks = q.fullBlocks.map(function (b) { return b.slice(); });
  for (let i = 0; i < count; i++) {
    const t = block.streamIndices[i];
    fullBlocks[block.map[t].block][block.map[t].pos] ^= 0xa5;
  }
  const grid = QRCore.regenerateMatrix(version, q.eclBits, q.mask, fullBlocks);

  const res = QRCore.decodeQR(grid, emptyDamage(N), N, { inferPadding: false });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, text);
  assert.equal(res.totalUnknownErrors, count);
});
