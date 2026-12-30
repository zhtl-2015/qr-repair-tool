'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { writeFormat, readFormat, formatCoords, bchFormat, versionInfoBits } = require('../src/core/format.js');
const { eclIndexFromBits } = require('../src/core/spec.js');

function gridWithFormat(eclBits, mask, N) {
  const g = new Uint8Array(N * N);
  writeFormat(g, N, eclBits, mask);
  return g;
}

test('format BCH is deterministic and format bits round trip', function () {
  const N = 37;
  for (let data = 0; data < 32; data++) {
    assert.equal(bchFormat(data), bchFormat(data));
    assert.equal((bchFormat(data) >> 10) & 0x1f, data);
  }
  for (let eclBits = 0; eclBits < 4; eclBits++) {
    for (let mask = 0; mask < 8; mask++) {
      const g = gridWithFormat(eclBits, mask, N);
      const res = readFormat(g, N);
      assert.equal(res.ok, true);
      assert.equal(res.eclBits, eclBits);
      assert.equal(res.ecl, eclIndexFromBits(eclBits));
      assert.equal(res.mask, mask);
      assert.equal(res.dist, 0);
    }
  }
});

test('format decoder tolerates up to three bit errors', function () {
  const N = 37;
  for (let eclBits = 0; eclBits < 4; eclBits++) {
    for (let mask = 0; mask < 8; mask++) {
      const g = gridWithFormat(eclBits, mask, N);
      const { coords1, coords2 } = formatCoords(N);
      for (let i = 0; i < 3; i++) {
        const a = coords1[i];
        const b = coords2[i];
        g[a[0] * N + a[1]] ^= 1;
        g[b[0] * N + b[1]] ^= 1;
      }
      const res = readFormat(g, N);
      assert.equal(res.ok, true);
      assert.equal(res.eclBits, eclBits);
      assert.equal(res.mask, mask);
      assert.equal(res.dist, 3);
    }
  }
});

test('format decoder rejects contradictory copies at equal distance', function () {
  const N = 37;
  const { coords1, coords2 } = formatCoords(N);
  const g = new Uint8Array(N * N);
  function writeRaw(coords, data5) {
    const fmt = bchFormat(data5) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const [r, c] = coords[i];
      g[r * N + c] = (fmt >> (14 - i)) & 1;
    }
  }

  writeRaw(coords1, 0);
  writeRaw(coords2, 8); // different ECL bits
  // Make each copy exactly one bit away from its own valid codeword. The
  // other codeword is at least seven bits away, so both nearest decodes have
  // distance 1 but disagree.
  const a = coords1[0];
  const b = coords2[0];
  g[a[0] * N + a[1]] ^= 1;
  g[b[0] * N + b[1]] ^= 1;

  const res = readFormat(g, N);
  assert.equal(res.ok, false);
  assert.match(res.reason, /矛盾/);
});

test('version info helper produces an 18-bit value', function () {
  for (const version of [7, 10, 27, 40]) {
    const bits = versionInfoBits(version);
    assert.equal((bits >> 12) & 0x3f, version);
    assert.ok(bits >= 0 && bits < (1 << 18));
  }
});
