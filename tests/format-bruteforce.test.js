'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const QRCore = require('../src/core');
const { encode } = require('../tools/qr-encoder.js');
const { formatCoords, bchFormat, readFormat } = require('../src/core/format.js');

function writeRawFormat(grid, N, coords, data5) {
  const fmt = bchFormat(data5) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const [r, c] = coords[i];
    grid[r * N + c] = (fmt >> (14 - i)) & 1;
  }
}

test('format-bit brute force recovers a QR with contradictory format copies', function () {
  const q = encode('hi', { version: 1, ecl: 'H', mask: 3 });
  const N = q.size;
  const grid = Uint8Array.from(q.grid);
  const { coords2 } = formatCoords(N);
  const actualData = (q.eclBits << 3) | q.mask;
  const otherData = actualData ^ 1; // same ECL, different mask

  writeRawFormat(grid, N, coords2, otherData);
  assert.equal(readFormat(grid, N).ok, false);

  const damage = new Uint8Array(N * N);
  const off = QRCore.decodeQR(grid, damage, N, {
    inferPadding: false,
    bruteForceFormat: false
  });
  assert.equal(off.ok, false);
  assert.equal(off.status, 'bad_format');

  const on = QRCore.decodeQR(grid, damage, N, {
    inferPadding: false,
    bruteForceFormat: true
  });
  assert.equal(on.ok, true, on.message);
  assert.equal(on.text, 'hi');
  assert.equal(on.formatBruteForced, true);
  assert.equal(on.mask, q.mask);

  const estimate = QRCore.estimateQR(grid, damage, N, { bruteForceFormat: true });
  assert.equal(estimate.formatBruteForced, true);
  assert.equal(estimate.formatTrials, 32);
  assert.ok(estimate.bits >= 0);
});

test('forceFormatBrute tries all 32 ECL/mask formats even when format bits are readable', function () {
  const q = encode('hi', { version: 1, ecl: 'H', mask: 3 });
  const damage = new Uint8Array(q.size * q.size);
  const res = QRCore.decodeQR(q.grid, damage, q.size, {
    inferPadding: false,
    forceFormatBrute: true
  });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.text, 'hi');
  assert.equal(res.mask, 3);
  assert.equal(res.formatBruteForced, true);

  const estimate = QRCore.estimateQR(q.grid, damage, q.size, { forceFormatBrute: true });
  assert.equal(estimate.formatBruteForced, true);
  assert.equal(estimate.formatTrials, 32);
});
