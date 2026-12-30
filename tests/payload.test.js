'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseQRData, inferPaddingStart, countBitsFor } = require('../src/core/payload.js');

function bitsToBytes(bits) {
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    out.push(v);
  }
  return out;
}

function putBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
}

function finish(bits, totalBytes, firstPad) {
  while (bits.length % 8) bits.push(0);
  const bytes = bitsToBytes(bits);
  let pad = firstPad === undefined ? 0xEC : firstPad;
  while (bytes.length < totalBytes) {
    bytes.push(pad);
    pad = pad === 0xEC ? 0x11 : 0xEC;
  }
  return Uint8Array.from(bytes);
}

for (const [name, make, expected] of [
  ['byte mode', function () {
    const bits = [];
    putBits(bits, 4, 4);
    putBits(bits, 2, 8);
    putBits(bits, 'h'.charCodeAt(0), 8);
    putBits(bits, 'i'.charCodeAt(0), 8);
    return finish(bits, 10);
  }, 'hi'],
  ['numeric mode', function () {
    const bits = [];
    putBits(bits, 1, 4);
    putBits(bits, 8, 10);
    putBits(bits, 12, 10);
    putBits(bits, 345, 10);
    putBits(bits, 67, 7);
    return finish(bits, 10);
  }, '01234567'],
  ['alphanumeric mode', function () {
    const bits = [];
    putBits(bits, 2, 4);
    putBits(bits, 5, 9);
    putBits(bits, 17 * 45 + 14, 11);
    putBits(bits, 21 * 45 + 21, 11);
    putBits(bits, 24, 6);
    return finish(bits, 10);
  }, 'HELLO']
]) {
  test('payload parser: ' + name, function () {
    const bytes = make();
    const res = parseQRData(bytes, 1);
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.text, expected);
    assert.ok(res.segments.length >= 1);
  });
}

test('payload parser rejects non-standard padding', function () {
  const bits = [];
  putBits(bits, 4, 4);
  putBits(bits, 1, 8);
  putBits(bits, 65, 8);
  const bytes = finish(bits, 10, 0x00);
  const res = parseQRData(bytes, 1);
  assert.equal(res.ok, false);
  assert.match(res.reason, /填充/);
});

test('padding can be inferred from a clean single-segment payload', function () {
  const bits = [];
  putBits(bits, 4, 4);
  putBits(bits, 2, 8);
  putBits(bits, 104, 8);
  putBits(bits, 105, 8);
  const data = finish(bits, 19);
  const info = inferPaddingStart(data, 1, 19);
  assert.equal(info.startByte, 4);
  assert.equal(info.assumedSingle, false);
  assert.equal(countBitsFor(1, 4), 8);
});
