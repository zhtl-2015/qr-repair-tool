'use strict';

const { ALNUM_CHARS } = require('./spec.js');

function bitAt(data, pos) {
  return (data[pos >> 3] >> (7 - (pos & 7))) & 1;
}

function readBits(data, pos, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | bitAt(data, pos + i);
  return v;
}

function countBitsFor(version, mode) {
  const g = version <= 9 ? 0 : (version <= 26 ? 1 : 2);
  if (mode === 1) return [10, 12, 14][g];
  if (mode === 2) return [9, 11, 13][g];
  if (mode === 4) return [8, 16, 16][g];
  if (mode === 8) return [8, 10, 12][g];
  return 0;
}

function payloadBitsFor(count, mode) {
  if (mode === 1) return Math.floor(count / 3) * 10 + [0, 4, 7][count % 3];
  if (mode === 2) return Math.floor(count / 2) * 11 + (count % 2) * 6;
  if (mode === 4) return count * 8;
  if (mode === 8) return count * 13;
  return 0;
}

function decodeBytes(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch (e) {
    try {
      return new TextDecoder('iso-8859-1').decode(Uint8Array.from(bytes));
    } catch (e2) {
      return Array.from(bytes).map(function (b) { return String.fromCharCode(b); }).join('');
    }
  }
}

function validatePadding(data, p, totalBits, text, segments) {
  let q = p;
  while (q % 8 !== 0) {
    if (q >= totalBits) break;
    if (bitAt(data, q) !== 0) return { ok: false, reason: '终止符后的对齐位非零' };
    q++;
  }

  let expected = 0xEC;
  while (q + 8 <= totalBits) {
    const v = readBits(data, q, 8);
    if (v !== expected) return { ok: false, reason: '填充字节不是 0xEC/0x11' };
    expected = expected === 0xEC ? 0x11 : 0xEC;
    q += 8;
  }
  while (q < totalBits) {
    if (bitAt(data, q) !== 0) return { ok: false, reason: '尾部非零位' };
    q++;
  }
  return { ok: true, text, segments, bitsUsed: p };
}

function parseQRData(data, version) {
  const totalBits = data.length * 8;
  let p = 0;
  let text = '';
  const segments = [];
  function fail(reason) { return { ok: false, reason }; }

  while (true) {
    if (p === totalBits) return { ok: true, text, segments, bitsUsed: p };
    if (p + 4 > totalBits) {
      for (let q = p; q < totalBits; q++) if (bitAt(data, q) !== 0) return fail('末尾不足4位且非零');
      return { ok: true, text, segments, bitsUsed: p };
    }

    const mode = readBits(data, p, 4);
    p += 4;
    if (mode === 0) return validatePadding(data, p, totalBits, text, segments);

    if (mode === 7) { // ECI
      if (p + 8 > totalBits) return fail('ECI 越界');
      const b = readBits(data, p, 8);
      p += 8;
      if ((b & 0x80) === 0) {
        // one-byte ECI designator
      } else if ((b & 0xc0) === 0x80) {
        if (p + 8 > totalBits) return fail('ECI 越界');
        p += 8;
      } else if ((b & 0xe0) === 0xc0) {
        if (p + 16 > totalBits) return fail('ECI 越界');
        p += 16;
      } else {
        return fail('ECI 指示字节非法');
      }
      continue;
    }

    if (mode === 5) continue; // FNC1 first position
    if (mode === 9) {
      if (p + 8 > totalBits) return fail('FNC1(2) 越界');
      p += 8;
      continue;
    }
    if (mode === 3) {
      if (p + 16 > totalBits) return fail('结构追加头越界');
      p += 16;
      continue;
    }

    if (mode === 1 || mode === 2 || mode === 4 || mode === 8) {
      const cb = countBitsFor(version, mode);
      if (p + cb > totalBits) return fail('字符计数越界');
      const count = readBits(data, p, cb);
      p += cb;
      const plen = payloadBitsFor(count, mode);
      if (p + plen > totalBits) return fail('数据段越界');

      if (mode === 1) {
        let s = '';
        let rem = count;
        while (rem >= 3) {
          const v = readBits(data, p, 10);
          p += 10;
          if (v >= 1000) return fail('数字段数值非法');
          s += String(v).padStart(3, '0');
          rem -= 3;
        }
        if (rem === 2) {
          const v = readBits(data, p, 7);
          p += 7;
          if (v >= 100) return fail('数字段数值非法');
          s += String(v).padStart(2, '0');
        } else if (rem === 1) {
          const v = readBits(data, p, 4);
          p += 4;
          if (v >= 10) return fail('数字段数值非法');
          s += String(v);
        }
        text += s;
        segments.push({ type: 'numeric', text: s });
      } else if (mode === 2) {
        let s = '';
        let rem = count;
        while (rem >= 2) {
          const v = readBits(data, p, 11);
          p += 11;
          const a = Math.floor(v / 45);
          const b = v % 45;
          if (a >= 45 || b >= 45) return fail('字母数字段数值非法');
          s += ALNUM_CHARS[a] + ALNUM_CHARS[b];
          rem -= 2;
        }
        if (rem === 1) {
          const v = readBits(data, p, 6);
          p += 6;
          if (v >= 45) return fail('字母数字段数值非法');
          s += ALNUM_CHARS[v];
        }
        text += s;
        segments.push({ type: 'alnum', text: s });
      } else if (mode === 4) {
        const arr = new Uint8Array(count);
        for (let i = 0; i < count; i++) {
          arr[i] = readBits(data, p, 8);
          p += 8;
        }
        const s = decodeBytes(arr);
        text += s;
        segments.push({ type: 'byte', bytes: arr, text: s });
      } else if (mode === 8) {
        const arr = [];
        for (let i = 0; i < count; i++) {
          const v = readBits(data, p, 13);
          p += 13;
          let w = ((Math.floor(v / 0xC0)) << 8) | (v % 0xC0);
          w += (w < 0x1F00) ? 0x8140 : 0xC140;
          arr.push((w >> 8) & 0xff, w & 0xff);
        }
        let s = '';
        try { s = new TextDecoder('shift_jis').decode(new Uint8Array(arr)); }
        catch (e) { s = '[Kanji]'; }
        text += s;
        segments.push({ type: 'kanji', text: s });
      }
      continue;
    }
    return fail('不支持的模式 ' + mode);
  }
}

function inferPaddingStart(data0, version, totalData) {
  const totalBits = totalData * 8;
  const avail = data0.length * 8;
  let p = 0;

  function singleEnd(segEnd) {
    let end = segEnd;
    if (end + 4 <= totalBits) end += 4;
    return { startByte: Math.ceil(end / 8), assumedSingle: true };
  }

  while (true) {
    if (p + 4 > avail) return null;
    const mode = readBits(data0, p, 4);
    p += 4;
    if (mode === 0) return { startByte: Math.ceil(p / 8), assumedSingle: false };

    if (mode === 7) {
      if (p + 8 > avail) return null;
      const b = readBits(data0, p, 8);
      p += 8;
      if ((b & 0x80) === 0) {
        // quiet
      } else if ((b & 0xc0) === 0x80) {
        if (p + 8 > avail) return null;
        p += 8;
      } else if ((b & 0xe0) === 0xc0) {
        if (p + 16 > avail) return null;
        p += 16;
      } else {
        return null;
      }
      continue;
    }
    if (mode === 5) continue;
    if (mode === 9) {
      if (p + 8 > avail) return null;
      p += 8;
      continue;
    }
    if (mode === 3) {
      if (p + 16 > avail) return null;
      p += 16;
      continue;
    }

    if (mode === 1 || mode === 2 || mode === 4 || mode === 8) {
      const cb = countBitsFor(version, mode);
      if (p + cb > avail) return null;
      const count = readBits(data0, p, cb);
      p += cb;
      const segEnd = p + payloadBitsFor(count, mode);
      if (segEnd > totalBits) return null;
      if (segEnd > avail) return singleEnd(segEnd);
      p = segEnd;
      continue;
    }
    return null;
  }
}

module.exports = {
  bitAt,
  readBits,
  countBitsFor,
  payloadBitsFor,
  parseQRData,
  inferPaddingStart,
  validatePadding
};
