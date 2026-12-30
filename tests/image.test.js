'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encode } = require('../tools/qr-encoder.js');
const { detectGeometry, sampleGrid, autoMarkDamage } = require('../src/image.js');

function renderLuminance(qr, scale, border) {
  const N = qr.size;
  const modules = N + 2 * border;
  const w = modules * scale;
  const h = w;
  const lum = new Uint8Array(w * h).fill(255);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!qr.grid[r * N + c]) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          lum[((border + r) * scale + y) * w + (border + c) * scale + x] = 0;
        }
      }
    }
  }
  return { lum, w, h };
}

test('geometry finder recognises generated QR versions and samples every module', function () {
  const scale = 6;
  const border = 4;
  for (const version of [5, 10, 15, 20]) {
    const qr = encode('geometry test', { version, ecl: 'M' });
    const { lum, w, h } = renderLuminance(qr, scale, border);

    const geom = detectGeometry(lum, w, h);
    assert.equal(geom.N, qr.size, 'version ' + version);
    assert.equal(geom.ratio, 1, 'version ' + version);
    assert.equal(geom.timing, 1, 'version ' + version);
    assert.equal(geom.x0, border * scale, 'version ' + version);

    const sampled = sampleGrid(lum, w, h, geom, 80);
    assert.equal(sampled.grid.length, qr.grid.length);
    for (let i = 0; i < qr.grid.length; i++) {
      assert.equal(sampled.grid[i], qr.grid[i], 'version ' + version + ' module ' + i);
    }
  }
});

test('geometry finder rejects an image with no dark QR area', function () {
  const w = 40;
  const h = 40;
  const lum = new Uint8Array(w * h).fill(255);
  assert.throws(function () { detectGeometry(lum, w, h); }, /找不到/);
});

test('automatic damage marking finds a substantial white patch', function () {
  const N = 20;
  const darkness = new Float32Array(N * N).fill(255);
  for (let r = 7; r <= 11; r++) {
    for (let c = 7; c <= 11; c++) darkness[r * N + c] = 0;
  }
  const damage = autoMarkDamage(darkness, N, 80);
  let count = 0;
  for (const v of damage) if (v) count++;
  assert.equal(count, 25);
  assert.equal(damage[9 * N + 9], 1);
  assert.equal(damage[0], 0);
});
