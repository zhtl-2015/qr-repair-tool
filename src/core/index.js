'use strict';

const gf = require('./gf256.js');
const spec = require('./spec.js');
const format = require('./format.js');
const layout = require('./layout.js');
const rs = require('./rs.js');
const payload = require('./payload.js');
const matrix = require('./matrix.js');
const repair = require('./repair.js');
const estimate = require('./estimate.js');

module.exports = {
  decodeQR: repair.decodeQR,
  estimateQR: estimate.estimateQR,
  parseQRData: payload.parseQRData,
  readFormat: format.readFormat,
  buildFunctionMask: layout.buildFunctionMask,
  buildDataPositions: layout.buildDataPositions,
  getBlockInfo: layout.getBlockInfo,
  buildStreamMap: layout.buildStreamMap,
  maskBit: matrix.maskBit,
  regenerateMatrix: matrix.regenerateMatrix,
  evaluateMasks: matrix.evaluateMasks,
  maskPenalty: matrix.maskPenalty,
  writeFunctionPatterns: matrix.writeFunctionPatterns,
  gf: { mul: gf.mul, inv: gf.inv, EXP: gf.EXP, LOG: gf.LOG },
  internals: { gf, spec, format, layout, rs, payload, matrix }
};
