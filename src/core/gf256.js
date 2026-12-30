'use strict';

// GF(256) arithmetic for QR Reed-Solomon codes. Primitive polynomial: 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

(function initTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function mul(a, b) {
  return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
}

// Callers only pass non-zero values. Keep the historical behaviour for zero.
function inv(a) {
  return EXP[255 - LOG[a]];
}

function pow(a, e) {
  if (e === 0) return 1;
  if (a === 0) return 0;
  const p = ((LOG[a] * e) % 255 + 255) % 255;
  return EXP[p];
}

module.exports = { EXP, LOG, mul, inv, pow };
