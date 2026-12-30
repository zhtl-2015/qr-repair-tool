'use strict';

// Pure, independently toggleable candidate filters. They are used both while
// the Worker is still enumerating and after a search has completed.

const UNRENDERABLE_RE = /[\p{C}\uFFFD\u2028\u2029]/u;
const ASCII_RE = /^[\x00-\x7F]*$/;
const URL_CHARS_RE = /^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+$/;
const BAD_PERCENT_RE = /%(?![0-9A-Fa-f]{2})/;

function hasUnrenderableChars(text) {
  return UNRENDERABLE_RE.test(String(text));
}

function isAsciiOnly(text) {
  return ASCII_RE.test(String(text));
}

/**
 * Strict HTTP(S) URL heuristic.
 *
 * - must start with http:// or https://
 * - must parse with the platform URL parser
 * - must not contain raw spaces/control/non-ASCII characters
 * - must not contain malformed %XX escapes
 * - must not contain characters that RFC 3986 would normally require to be
 *   percent-encoded (for example `{}`, `|`, backslash, quotes, angle brackets)
 */
function isStrictHttpUrl(text) {
  const s = String(text);
  if (!/^https?:\/\//i.test(s)) return false;
  if (!URL_CHARS_RE.test(s)) return false;
  if (BAD_PERCENT_RE.test(s)) return false;

  let url;
  try {
    url = new URL(s);
  } catch (e) {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!url.hostname) return false;
  return true;
}

/**
 * Returns true when all enabled rules pass. `formatBruteForced` disables the
 * original-mask rule because there is no trustworthy original mask in that
 * mode.
 */
function passesSolution(solution, rules, formatBruteForced) {
  rules = rules || {};
  const text = solution && solution.text !== undefined ? String(solution.text) : '';

  if (rules.textContains && text.indexOf(rules.textContains) === -1) return false;
  if (rules.printable && hasUnrenderableChars(text)) return false;
  if (rules.ascii && !isAsciiOnly(text)) return false;
  if (rules.httpUrl && !isStrictHttpUrl(text)) return false;
  if (rules.maskMatch && !formatBruteForced && !solution.maskMatch) return false;
  return true;
}

module.exports = {
  hasUnrenderableChars,
  isAsciiOnly,
  isStrictHttpUrl,
  passesSolution
};
