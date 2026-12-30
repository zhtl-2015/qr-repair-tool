'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hasUnrenderableChars,
  isAsciiOnly,
  isStrictHttpUrl,
  passesSolution
} = require('../src/filters.js');

test('unrenderable-character rule rejects controls and other non-printables', function () {
  assert.equal(hasUnrenderableChars('hello'), false);
  assert.equal(hasUnrenderableChars('你好'), false);
  assert.equal(hasUnrenderableChars('hello\nworld'), true);
  assert.equal(hasUnrenderableChars('a\u0000b'), true);
  assert.equal(hasUnrenderableChars('a\u200bb'), true);
  assert.equal(hasUnrenderableChars('a\uFFFD'), true);
  assert.equal(hasUnrenderableChars('a\uE000'), true);
});

test('ASCII rule rejects Chinese and other non-ASCII text', function () {
  assert.equal(isAsciiOnly('https://example.com/a?b=1'), true);
  assert.equal(isAsciiOnly('hello world'), true);
  assert.equal(isAsciiOnly('中文'), false);
  assert.equal(isAsciiOnly('café'), false);
  assert.equal(isAsciiOnly('hello 😀'), false);
});

test('strict URL rule accepts well-formed HTTP(S) URLs', function () {
  const good = [
    'https://example.com',
    'https://example.com/',
    'http://localhost:8080/a/b?x=1&y=2',
    'https://example.com/path?q=%E4%B8%AD%E6%96%87&next=https%3A%2F%2Fexample.org%2F',
    'https://user:pass@example.com/p#frag'
  ];
  for (const value of good) assert.equal(isStrictHttpUrl(value), true, value);
});

test('strict URL rule rejects missing scheme, malformed escapes and raw characters', function () {
  const bad = [
    'example.com/a',
    'ftp://example.com/a',
    'https://example.com/a b',
    'https://例子.com/a',
    'https://example.com/%ZZ',
    'https://example.com/foo|bar',
    'https://example.com/foo\\bar',
    'https://example.com/<x>',
    'https://',
    'https://example.com/a\nb'
  ];
  for (const value of bad) assert.equal(isStrictHttpUrl(value), false, value);
});

test('multiple enabled rules are combined with AND', function () {
  const solution = { text: 'https://example.com/a?x=1', maskMatch: false };

  assert.equal(passesSolution(solution, {}, false), true);
  assert.equal(passesSolution(solution, { textContains: 'example' }, false), true);
  assert.equal(passesSolution(solution, { textContains: 'other' }, false), false);
  assert.equal(passesSolution(solution, { printable: true, ascii: true, httpUrl: true }, false), true);
  assert.equal(passesSolution({ text: '中文说明' }, { printable: true, ascii: true, httpUrl: true }, false), false);
  assert.equal(passesSolution(solution, { maskMatch: true }, false), false);
});

test('mask-match rule is ignored when format bits were brute-forced', function () {
  const solution = { text: 'https://example.com', maskMatch: false };
  assert.equal(passesSolution(solution, { maskMatch: true }, false), false);
  assert.equal(passesSolution(solution, { maskMatch: true }, true), true);
});
