'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeBlock, encodeBlock } = require('../src/core/rs.js');

function rng(seed) {
  let x = seed >>> 0 || 1;
  return function next() {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 0x100000000;
  };
}

function randomInt(rand, max) {
  return Math.floor(rand() * (max + 1));
}

function shuffle(array, rand) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = randomInt(rand, i);
    const t = array[i];
    array[i] = array[j];
    array[j] = t;
  }
  return array;
}

function makeCodeword(rand, k, nsym) {
  const data = Array.from({ length: k }, function () { return randomInt(rand, 255); });
  return { data, codeword: encodeBlock(data, nsym) };
}

function corrupt(rand, codeword, positions) {
  const copy = codeword.slice();
  for (const p of positions) copy[p] ^= randomInt(rand, 255) + 1;
  return copy;
}

test('RS encode/decode round trip without damage', function () {
  const rand = rng(1);
  for (const nsym of [7, 10, 22, 24, 30]) {
    for (const k of [5, 9, 16, 30]) {
      const { codeword } = makeCodeword(rand, k, nsym);
      const res = decodeBlock(codeword, [], nsym);
      assert.equal(res.ok, true);
      assert.deepEqual(res.codeword, codeword);
      assert.equal(res.unknownCount, 0);
    }
  }
});

test('RS corrects every number of known erasures up to ECC capacity', function () {
  const rand = rng(2);
  for (const nsym of [7, 10, 22, 24, 30]) {
    for (let e = 0; e <= nsym; e++) {
      const { codeword } = makeCodeword(rand, 17, nsym);
      const positions = shuffle(Array.from({ length: codeword.length }, function (_, i) { return i; }), rand);
      const erasures = positions.slice(0, e);
      const received = corrupt(rand, codeword, erasures);
      const res = decodeBlock(received, erasures, nsym);
      assert.equal(res.ok, true, 'nsym=' + nsym + ' e=' + e + ': ' + res.reason);
      assert.deepEqual(res.codeword, codeword);
      assert.equal(res.unknownCount, 0);
    }
  }
});

test('RS corrects unknown errors up to half the ECC capacity', function () {
  const rand = rng(3);
  for (const nsym of [7, 10, 22, 24, 30]) {
    for (let t = 0; t <= Math.floor(nsym / 2); t++) {
      const { codeword } = makeCodeword(rand, 19, nsym);
      const positions = shuffle(Array.from({ length: codeword.length }, function (_, i) { return i; }), rand);
      const errors = positions.slice(0, t);
      const received = corrupt(rand, codeword, errors);
      const res = decodeBlock(received, [], nsym);
      assert.equal(res.ok, true, 'nsym=' + nsym + ' t=' + t + ': ' + res.reason);
      assert.deepEqual(res.codeword, codeword);
      assert.equal(res.unknownCount, t);
      assert.deepEqual(res.unknownPositions.slice().sort(function (a, b) { return a - b; }), errors.slice().sort(function (a, b) { return a - b; }));
    }
  }
});

test('RS corrects combined known erasures and unknown errors', function () {
  const rand = rng(4);
  for (const nsym of [7, 10, 22, 24, 30]) {
    for (let t = 0; t <= Math.floor(nsym / 2); t++) {
      const maxE = nsym - 2 * t;
      for (const e of [0, Math.floor(maxE / 2), maxE]) {
        const { codeword } = makeCodeword(rand, 15, nsym);
        const positions = shuffle(Array.from({ length: codeword.length }, function (_, i) { return i; }), rand);
        const erasures = positions.slice(0, e);
        const unknownPositions = positions.slice(e, e + t);
        const received = corrupt(rand, codeword, erasures.concat(unknownPositions));
        const res = decodeBlock(received, erasures, nsym);
        assert.equal(res.ok, true, 'nsym=' + nsym + ' t=' + t + ' e=' + e + ': ' + res.reason);
        assert.deepEqual(res.codeword, codeword);
        assert.equal(res.unknownCount, t);
      }
    }
  }
});

test('RS rejects erasure counts beyond ECC capacity', function () {
  const rand = rng(5);
  const { codeword } = makeCodeword(rand, 12, 10);
  const res = decodeBlock(corrupt(rand, codeword, [0]), Array.from({ length: 11 }, function (_, i) { return i; }), 10);
  assert.equal(res.ok, false);
  assert.match(res.reason, /超过/);
});
