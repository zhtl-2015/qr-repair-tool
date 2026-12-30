'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const QRCore = require('../src/core');
const { isStrictHttpUrl, isAsciiOnly, hasUnrenderableChars, passesSolution } = require('../src/filters.js');

const FIXTURES = path.join(__dirname, 'fixtures');

function loadMatrix(name) {
  const meta = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
  const grid = new Uint8Array(meta.size * meta.size);
  for (let r = 0; r < meta.size; r++) {
    for (let c = 0; c < meta.size; c++) {
      grid[r * meta.size + c] = meta.modules[r][c] === '1' ? 1 : 0;
    }
  }
  return { meta, grid, damage: new Uint8Array(meta.size * meta.size) };
}

test('generated URL fixtures span versions, ECC levels and data sizes', function () {
  const files = [
    'v1-m-short-url.json',
    'v5-h-short-url.json',
    'v10-q-params-url.json',
    'v15-h-long-url.json',
    'v20-l-very-long-url.json'
  ];
  const seenLengths = new Set();
  for (const file of files) {
    const { meta, grid, damage } = loadMatrix(file);
    const res = QRCore.decodeQR(grid, damage, meta.size, {
      inferPadding: true,
        bruteForceFormat: false
    });
    assert.equal(res.ok, true, file + ': ' + res.message);
    assert.equal(res.text, meta.text, file);
    assert.equal(isStrictHttpUrl(meta.text), true, file);
    assert.equal(isAsciiOnly(meta.text), true, file);
    assert.equal(hasUnrenderableChars(meta.text), false, file);
    seenLengths.add(meta.text.length);
  }
  assert.ok(seenLengths.size >= 5);
});

test('generated non-ASCII and malformed-URL fixtures exercise filters', function () {
  const chinese = loadMatrix('v5-m-chinese-text.json');
  const bad = loadMatrix('v5-m-bad-url.json');
  assert.equal(isAsciiOnly(chinese.meta.text), false);
  assert.equal(isStrictHttpUrl(chinese.meta.text), false);
  assert.equal(isStrictHttpUrl(bad.meta.text), false);
  assert.equal(isAsciiOnly(bad.meta.text), false);
  assert.equal(hasUnrenderableChars(chinese.meta.text), false);
});

test('boundary fixtures cover forced masks, broken format bits and gray shapes', function () {
  const forced = loadMatrix('v5-h-forced-mask-4-clean.json');
  const forcedRes = QRCore.decodeQR(forced.grid, forced.damage, forced.meta.size, {
    inferPadding: true,
    bruteForceFormat: false
  });
  assert.equal(forcedRes.ok, true, forcedRes.message);
  assert.equal(forcedRes.text, forced.meta.text);
  assert.equal(forcedRes.maskMatch, false);

  const broken = loadMatrix('v5-h-format-bits-broken-clean.json');
  const brokenRes = QRCore.decodeQR(broken.grid, broken.damage, broken.meta.size, {
    inferPadding: true,
    bruteForceFormat: true
  });
  assert.equal(brokenRes.ok, true, brokenRes.message);
  assert.equal(brokenRes.formatBruteForced, true);
  assert.equal(brokenRes.text, broken.meta.text);

  const brokenGray = loadMatrix('v5-h-format-bits-broken-gray-circle.json');
  const brokenGrayDamage = new Uint8Array(brokenGray.meta.size * brokenGray.meta.size);
  for (const [r, c] of brokenGray.meta.knownDamage) brokenGrayDamage[r * brokenGray.meta.size + c] = 1;
  const brokenGrayRes = QRCore.decodeQR(brokenGray.grid, brokenGrayDamage, brokenGray.meta.size, {
    inferPadding: true,
    bruteForceFormat: true
  });
  assert.equal(brokenGrayRes.ok, true, brokenGrayRes.message);
  assert.equal(brokenGrayRes.formatBruteForced, true);
  assert.equal(brokenGrayRes.text, brokenGray.meta.text);

  const unknown = loadMatrix('v5-h-unknown-gray-ellipse.json');
  const unknownRes = QRCore.decodeQR(unknown.grid, unknown.damage, unknown.meta.size, {
    inferPadding: true,
    bruteForceFormat: false
  });
  assert.equal(unknownRes.ok, true, unknownRes.message);
  assert.equal(unknownRes.text, unknown.meta.text);
  assert.ok(unknownRes.totalUnknownErrors > 0);

  const grayFiles = [
    'v5-h-forced-mask-4-gray-circle.json',
    'v5-h-known-and-unknown-gray.json',
    'v10-q-manual-gray-ellipse.json',
    'v10-q-manual-gray-diamond.json',
    'v15-h-manual-gray-multi.json',
    'v20-l-manual-gray-circle.json'
  ];
  for (const file of grayFiles) {
    const { meta, grid } = loadMatrix(file);
    const damage = new Uint8Array(meta.size * meta.size);
    for (const [r, c] of meta.knownDamage) damage[r * meta.size + c] = 1;
    const res = QRCore.decodeQR(grid, damage, meta.size, {
      inferPadding: true,
        bruteForceFormat: false
    });
    assert.equal(res.ok, true, file + ': ' + res.message);
    assert.equal(res.text, meta.text, file);
  }
});

test('filter rules can be combined against the generated candidates', function () {
  const chinese = loadMatrix('v5-m-chinese-text.json').meta;
  const badUrl = loadMatrix('v5-m-bad-url.json').meta;
  const goodUrl = loadMatrix('v5-h-short-url.json').meta;
  const candidates = [
    { text: chinese.text, maskMatch: true },
    { text: badUrl.text, maskMatch: true },
    { text: goodUrl.text, maskMatch: true }
  ];

  const urlOnly = candidates.filter(function (s) {
    return passesSolution(s, { httpUrl: true }, false);
  });
  assert.deepEqual(urlOnly.map(function (s) { return s.text; }), [goodUrl.text]);

  const asciiUrl = candidates.filter(function (s) {
    return passesSolution(s, { ascii: true, httpUrl: true }, false);
  });
  assert.deepEqual(asciiUrl.map(function (s) { return s.text; }), [goodUrl.text]);

  const printable = candidates.filter(function (s) {
    return passesSolution(s, { printable: true }, false);
  });
  assert.equal(printable.length, 3);

  const maskIgnored = candidates.filter(function (s) {
    return passesSolution(s, { maskMatch: true }, true);
  });
  assert.equal(maskIgnored.length, 3);
});
