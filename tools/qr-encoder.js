'use strict';

/**
 * Minimal QR encoder used by tests and tools/generate-qr.js.
 * Byte mode only, versions 1-40. The product itself only decodes.
 */
const QRCore = require('../src/core/index.js');
const { eclBitsFromIndex, ECL_INDEX_BY_NAME } = require('../src/core/spec.js');

const { buildFunctionMask, buildDataPositions, getBlockInfo, evaluateMasks, regenerateMatrix } = QRCore;
const { encodeBlock } = QRCore.internals.rs;

function totalCodewords(version) {
  return Math.floor(buildDataPositions(version, buildFunctionMask(version)).length / 8);
}

function byteCountBits(version) {
  return version <= 9 ? 8 : 16;
}

function dataCapacityBytes(version, eclIndex) {
  const info = getBlockInfo(version, eclIndex, totalCodewords(version));
  return info ? info.totalData : -1;
}

function fits(version, eclIndex, byteLength) {
  const cap = dataCapacityBytes(version, eclIndex);
  if (cap < 0) return false;
  const bitLen = 4 + byteCountBits(version) + byteLength * 8;
  return bitLen <= cap * 8;
}

function chooseVersion(byteLength, eclIndex) {
  for (let v = 1; v <= 40; v++) {
    if (fits(v, eclIndex, byteLength)) return v;
  }
  throw new Error('内容太长，超过版本 40 的容量');
}

function appendBits(out, value, length) {
  for (let i = length - 1; i >= 0; i--) out.push((value >> i) & 1);
}

function buildDataCodewords(bytes, version, eclIndex) {
  const info = getBlockInfo(version, eclIndex, totalCodewords(version));
  const capacityBits = info.totalData * 8;
  const bits = [];

  appendBits(bits, 4, 4); // byte mode
  appendBits(bits, bytes.length, byteCountBits(version));
  for (const byte of bytes) appendBits(bits, byte, 8);

  if (bits.length > capacityBits) throw new Error('内容超过所选版本容量');

  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    out.push(v);
  }

  let pad = 0xEC;
  while (out.length < info.totalData) {
    out.push(pad);
    pad = pad === 0xEC ? 0x11 : 0xEC;
  }
  return out;
}

function encode(text, options) {
  options = options || {};
  const eclName = (options.ecl || 'M').toUpperCase();
  if (!(eclName in ECL_INDEX_BY_NAME)) throw new Error('未知纠错等级: ' + eclName);
  const eclIndex = ECL_INDEX_BY_NAME[eclName];
  const eclBits = eclBitsFromIndex(eclIndex);
  const bytes = Array.from(Buffer.from(String(text), 'utf8'));

  let version = options.version;
  if (version === undefined || version === null) {
    version = chooseVersion(bytes.length, eclIndex);
  }
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new Error('版本必须是 1-40');
  if (!fits(version, eclIndex, bytes.length)) throw new Error('内容超过版本 ' + version + ' 的容量');

  const data = buildDataCodewords(bytes, version, eclIndex);
  const info = getBlockInfo(version, eclIndex, totalCodewords(version));
  const blocks = [];
  let dataOffset = 0;
  for (const len of info.datLens) {
    blocks.push(data.slice(dataOffset, dataOffset + len));
    dataOffset += len;
  }

  const fullBlocks = blocks.map(function (dataBlock) {
    return encodeBlock(dataBlock, info.eccLen);
  });

  let mask = options.mask;
  if (mask === undefined || mask === null || mask === 'auto') {
    mask = evaluateMasks(version, eclBits, fullBlocks).bestMask;
  }
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error('mask 必须是 0-7 或 auto');

  const grid = regenerateMatrix(version, eclBits, mask, fullBlocks);
  return {
    text: String(text),
    version,
    ecl: eclName,
    eclIndex,
    eclBits,
    mask,
    grid,
    fullBlocks,
    dataCodewords: data,
    size: 17 + 4 * version
  };
}

module.exports = {
  encode,
  totalCodewords,
  dataCapacityBytes,
  buildDataCodewords
};
