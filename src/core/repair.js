'use strict';

const { buildDataPositions, buildFunctionMask, getBlockInfo, buildStreamMap } = require('./layout.js');
const { readFormat } = require('./format.js');
const { decodeBlock, prepareEnum } = require('./rs.js');
const { parseQRData, inferPaddingStart } = require('./payload.js');
const { evaluateMasks, regenerateMatrix, maskBit } = require('./matrix.js');
const { mul } = require('./gf256.js');
const { eclIndexFromBits } = require('./spec.js');

function sortUnique(arr) {
  arr.sort(function (a, b) { return a - b; });
  const out = [];
  for (let i = 0; i < arr.length; i++) if (i === 0 || arr[i] !== arr[i - 1]) out.push(arr[i]);
  return out;
}

function popcount(x) {
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/**
 * Top-level QR repair.
 *
 * Options:
 *   maxSolutions stop collecting after this many candidates.
 *   inferPadding try to infer 0xEC/0x11 padding and remove those erasures.
 *   onProgress   optional callback receiving stage/progress objects.
 */
function decodeWithFormat(grid, damage, N, opts, forcedFormat) {
  opts = opts || {};
  const version = (N - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40) {
    return { ok: false, status: 'bad_size', message: '网格尺寸不是合法 QR 版本' };
  }

  let fmt;
  if (forcedFormat) {
    fmt = {
      ok: true,
      forced: true,
      data: ((forcedFormat.eclBits & 3) << 3) | (forcedFormat.mask & 7),
      dist: forcedFormat.dist === undefined ? 99 : forcedFormat.dist,
      ecl: eclIndexFromBits(forcedFormat.eclBits),
      mask: forcedFormat.mask & 7,
      eclBits: forcedFormat.eclBits & 3,
      raw1: forcedFormat.raw1,
      raw2: forcedFormat.raw2,
      data1: forcedFormat.data1,
      data2: forcedFormat.data2
    };
  } else {
    fmt = readFormat(grid, N);
    if (!fmt.ok) {
      return { ok: false, status: 'bad_format', message: fmt.reason || '格式位无法解码', format: fmt };
    }
  }

  const formatBruteForced = !!(forcedFormat && forcedFormat.bruteForced);
  const ecl = fmt.ecl;
  const mask = fmt.mask;
  const func = buildFunctionMask(version);
  const pos = buildDataPositions(version, func);
  const totalCodewords = Math.floor(pos.length / 8);
  const info = getBlockInfo(version, ecl, totalCodewords);
  if (!info) return { ok: false, status: 'bad_structure', message: 'RS 块结构异常' };

  const stream = new Uint8Array(totalCodewords);
  for (let t = 0; t < totalCodewords; t++) {
    let v = 0;
    for (let b = 0; b < 8; b++) {
      const rc = pos[t * 8 + b];
      const bit = (grid[rc[0] * N + rc[1]] ? 1 : 0) ^ (maskBit(mask, rc[0], rc[1]) ? 1 : 0);
      v = (v << 1) | bit;
    }
    stream[t] = v;
  }

  const map = buildStreamMap(info);
  const baseBlocks = [];
  const baseMasks = [];
  for (let b = 0; b < info.numBlocks; b++) {
    const len = info.datLens[b] + info.eccLen;
    baseBlocks.push(new Uint8Array(len));
    baseMasks.push(new Uint8Array(len));
  }

  for (let t = 0; t < totalCodewords; t++) {
    const m = map[t];
    baseBlocks[m.block][m.pos] = stream[t];

    let maskBits = 0;
    for (let b = 0; b < 8; b++) {
      const rc = pos[t * 8 + b];
      if (damage && damage[rc[0] * N + rc[1]]) maskBits |= (1 << (7 - b));
    }
    baseMasks[m.block][m.pos] = maskBits;
  }

  const baseErasures = [];
  for (let b = 0; b < info.numBlocks; b++) {
    baseErasures.push([]);
    for (let p = 0; p < baseMasks[b].length; p++) {
      if (baseMasks[b][p]) baseErasures[b].push(p);
    }
  }

  const blockStart = [];
  let off = 0;
  for (let b = 0; b < info.numBlocks; b++) {
    blockStart.push(off);
    off += info.datLens[b];
  }

  function baseFreeCounts() {
    return baseErasures.map(function (e) { return Math.max(0, e.length - info.eccLen); });
  }

  const rawFree = baseFreeCounts();
  const rawTotalFree = rawFree.reduce(function (a, b) { return a + b; }, 0);
  const exhaustive = opts.exhaustive === true;
  const probeMaxBits = opts.probeMaxBits === undefined ? null : opts.probeMaxBits;
  const maxSolutions = opts.maxSolutions === undefined ? Infinity : opts.maxSolutions;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const onCandidate = typeof opts.onCandidate === 'function' ? opts.onCandidate : null;
  const decodeStart = Date.now();
  let stageNumber = 0;

  function createStage(label, total) {
    stageNumber++;
    const number = stageNumber;
    const totalSafe = Math.max(0, Number(total) || 0);
    const start = Date.now();
    let lastEmit = Date.now();
    let lastProcessed = -1;

    function emit(processed, done, failed, reason) {
      if (!onProgress) return;
      const p = Math.max(0, Math.min(totalSafe, processed));
      const elapsed = Date.now() - start;
      const percent = done ? 100 : (totalSafe > 0 ? Math.floor(p / totalSafe * 100) : 0);
      let etaMs = null;
      if (!done && totalSafe > 0 && p > 0) {
        etaMs = Math.round(elapsed * (totalSafe - p) / p);
      }
      onProgress({
        kind: 'progress',
        stage: number,
        label,
        total: totalSafe,
        processed: p,
        percent,
        elapsedMs: elapsed,
        etaMs,
        done: !!done,
        failed: !!failed,
        reason: reason || ''
      });
    }

    emit(0, false, false, '');
    return {
      number,
      label,
      total: totalSafe,
      update(processed) {
        if (processed === lastProcessed) return;
        const now = Date.now();
        if (processed < totalSafe && now - lastEmit < 100) return;
        lastProcessed = processed;
        lastEmit = now;
        emit(processed, false, false, '');
      },
      finish(failed, reason) {
        lastProcessed = totalSafe;
        emit(totalSafe, true, failed, reason || '');
      }
    };
  }

  function applyPadding(erasures, blocks, padStart) {
    if (padStart === null || padStart === undefined) return;
    for (let b = 0; b < info.numBlocks; b++) {
      for (let d = 0; d < info.datLens[b]; d++) {
        const g = blockStart[b] + d;
        if (g >= padStart && g < info.totalData) {
          blocks[b][d] = ((g - padStart) % 2 === 0) ? 0xEC : 0x11;
          const idx = erasures[b].indexOf(d);
          if (idx >= 0) erasures[b].splice(idx, 1);
        }
      }
    }
  }

  function makeState(padStart) {
    const erasures = baseErasures.map(function (e) { return e.slice(); });
    const blocks = baseBlocks.map(function (b) { return Uint8Array.from(b); });
    applyPadding(erasures, blocks, padStart);
    const freeCounts = erasures.map(function (e) { return Math.max(0, e.length - info.eccLen); });
    const totalFree = freeCounts.reduce(function (a, b) { return a + b; }, 0);
    return {
      padStart,
      erasures,
      blocks,
      freeCounts,
      totalFree
    };
  }

  function candidateValues(byteValue, maskBits) {
    const out = [];
    const knownMask = (~maskBits) & 0xFF;
    for (let v = 0; v < 256; v++) {
      if (((v ^ byteValue) & knownMask) === 0) out.push(v);
    }
    return out;
  }

  function evaluateFullBlocks(fullBlocks) {
    const datas = [];
    const fullData = new Uint8Array(info.totalData);
    let o = 0;
    for (let b = 0; b < info.numBlocks; b++) {
      const data = fullBlocks[b].slice(0, info.datLens[b]);
      datas.push(data);
      fullData.set(data, o);
      o += info.datLens[b];
    }
    const parsed = parseQRData(fullData, version);
    if (!parsed.ok) return null;
    return { datas, parsed, fullData, fullBlocks };
  }

  function makeSolution(values, r) {
    const me = evaluateMasks(version, fmt.eclBits, r.fullBlocks);
    return {
      values: values.slice(),
      text: r.parsed.text,
      segments: r.parsed.segments,
      fullData: r.fullData,
      fullBlocks: r.fullBlocks,
      datas: r.datas,
      parsed: r.parsed,
      maskEval: me,
      maskMatch: me.bestMask === mask
    };
  }

  function mergeSolutionArrays(lists) {
    const byText = new Map();
    for (const list of lists) {
      if (!list) continue;
      for (const sol of list) {
        const previous = byText.get(sol.text);
        if (!previous || (!previous.maskMatch && sol.maskMatch)) {
          byText.set(sol.text, sol);
        }
      }
    }
    return Array.from(byText.values());
  }
  function resultOk(stage, state, solutions, meta) {
    meta = meta || {};
    return {
      status: 'ok',
      stage: stage.number,
      stageLabel: stage.label,
      stageCount: stageNumber,
      searchBits: meta.searchBits || 0,
      searchCandidates: meta.searchCandidates || 1,
      freeCounts: state.freeCounts,
      totalFree: state.totalFree,
      erasures: state.erasures,
      padStart: state.padStart,
      blockDatas: solutions[0].datas,
      parsed: solutions[0].parsed,
      fullData: solutions[0].fullData,
      solutions,
      enumBlocks: meta.enumBlocks || [],
      enumVars: meta.enumVars || [],
      fixedFull: meta.fixedFull || [],
      unknownCounts: meta.unknownCounts || new Array(info.numBlocks).fill(0),
      unknownPositions: meta.unknownPositions || [],
      truncated: !!meta.truncated
    };
  }

  function resultFail(stage, state, reason, extra) {
    extra = extra || {};
    return Object.assign({
      status: 'fail',
      reason,
      stage: stage ? stage.number : undefined,
      stageLabel: stage ? stage.label : undefined,
      stageCount: stageNumber,
      freeCounts: state.freeCounts,
      totalFree: state.totalFree,
      erasures: state.erasures,
      padStart: state.padStart
    }, extra);
  }

  function mergeOkResults(a, b, label) {
    const solutions = mergeSolutionArrays([a.solutions, b.solutions]);
    return Object.assign({}, a, {
      status: 'ok',
      stage: Math.max(a.stage || 0, b.stage || 0),
      stageLabel: label,
      stageCount: stageNumber,
      solutions,
      blockDatas: solutions[0].datas,
      parsed: solutions[0].parsed,
      fullData: solutions[0].fullData,
      truncated: !!(a.truncated || b.truncated),
      unknownCounts: a.unknownCounts || b.unknownCounts || new Array(info.numBlocks).fill(0),
      unknownPositions: a.unknownPositions || b.unknownPositions || []
    });
  }
  function emitCandidate(sol, stage, state, meta) {
    if (!onCandidate) return;
    meta = meta || {};
    onCandidate({
      values: sol.values,
      text: sol.text,
      segments: sol.segments,
      fullData: sol.fullData,
      fullBlocks: sol.fullBlocks,
      maskEval: sol.maskEval,
      maskMatch: sol.maskMatch
    }, {
      version,
      ecl,
      eclBits: fmt.eclBits,
      mask,
      formatBruteForced,
      formatForcedByOption: opts.forceFormatBrute === true,
      formatBitsReadable: !!fmt.ok,
      numBlocks: info.numBlocks,
      eccLen: info.eccLen,
      datLens: info.datLens,
      rawFreeCounts: rawFree,
      rawTotalFree,
      freeCounts: state.freeCounts,
      totalFree: state.totalFree,
      erasureCounts: state.erasures.map(function (e) { return e.length; }),
      paddingUsed: state.padStart !== null,
      paddingInfo: state.padStart !== null
        ? { startByte: state.padStart, assumedSingle: padAssumedSingle }
        : null,
      stage: stage.number,
      stageLabel: stage.label,
      stageCount: stageNumber,
      searchBits: meta.searchBits || 0,
      searchCandidates: meta.searchCandidates || 1,
      unknownCounts: meta.unknownCounts || new Array(info.numBlocks).fill(0),
      unknownPositions: meta.unknownPositions || [],
      elapsedMs: Date.now() - decodeStart
    });
  }

  function attemptCombined(state, prefix) {
    const label = prefix + '联合解码（全部已标擦除）';
    if (state.erasures.some(function (e) { return e.length > info.eccLen; })) {
      const st = createStage(label, 1);
      st.finish(true, '存在块的擦除数超过 ECC 容量');
      return resultFail(st, state, '存在块的擦除数超过 ECC 容量');
    }

    const st = createStage(label, info.numBlocks);
    const fullBlocks = [];
    const unknownCounts = new Array(info.numBlocks).fill(0);
    const unknownPositions = [];

    for (let b = 0; b < info.numBlocks; b++) {
      const res = decodeBlock(state.blocks[b], state.erasures[b], info.eccLen);
      st.update(b + 1);
      if (!res.ok) {
        st.finish(true, res.reason);
        return resultFail(st, state, res.reason, { block: b });
      }
      fullBlocks[b] = res.codeword;
      unknownCounts[b] = res.unknownCount;
      if (res.unknownPositions.length) unknownPositions.push({ block: b, positions: res.unknownPositions });
    }

    const evaluated = evaluateFullBlocks(fullBlocks);
    if (!evaluated) {
      st.finish(true, 'RS 通过但载荷结构/填充不合法');
      return resultFail(st, state, 'RS 通过但载荷结构/填充不合法', { unknownCounts, unknownPositions });
    }

    const sol = makeSolution([], evaluated);
    emitCandidate(sol, st, state, { unknownCounts, unknownPositions, searchCandidates: 1 });
    st.finish(false);
    return resultOk(st, state, [sol], { unknownCounts, unknownPositions, searchCandidates: 1 });
  }

  function attemptGuessStage(state, guesses, prefix) {
    const totalBits = guesses.reduce(function (a, g) { return a + g.k; }, 0);
    let totalCandidates = 1;
    for (const g of guesses) totalCandidates *= g.candidates.length;

    const label = prefix + '部分位猜测（' + guesses.length + ' 个码字 / ' + totalBits + ' bit）';
    const st = createStage(label, totalCandidates);

    const guessedPositions = state.erasures.map(function () { return []; });
    for (const g of guesses) guessedPositions[g.block].push(g.pos);
    for (let b = 0; b < info.numBlocks; b++) guessedPositions[b].sort(function (a, c) { return a - c; });

    const remainingErasures = state.erasures.map(function (arr, b) {
      if (!guessedPositions[b].length) return arr.slice();
      const set = new Set(guessedPositions[b]);
      return arr.filter(function (p) { return !set.has(p); });
    });

    const workBlocks = state.blocks.map(function (b) { return Uint8Array.from(b); });
    const fixedBlocks = [];
    const fixedUnknownCounts = new Array(info.numBlocks).fill(0);
    const fixedUnknownPositions = [];
    const guessedBlocks = new Set(guesses.map(function (g) { return g.block; }));

    // Blocks without any guessed symbols do not change between candidate
    // combinations, so decode them once.
    for (let b = 0; b < info.numBlocks; b++) {
      if (guessedBlocks.has(b)) continue;
      const res = decodeBlock(state.blocks[b], remainingErasures[b], info.eccLen);
      if (!res.ok) {
        st.finish(true, '块 ' + b + ': ' + res.reason);
        return resultFail(st, state, res.reason, { block: b });
      }
      fixedBlocks[b] = res.codeword;
      fixedUnknownCounts[b] = res.unknownCount;
      if (res.unknownPositions.length) fixedUnknownPositions.push({ block: b, positions: res.unknownPositions });
    }

    const solutions = [];
    let truncated = false;
    let processed = 0;
    let chosenUnknownCounts = null;
    let chosenUnknownPositions = null;
    let seen = null;
    const guessValues = new Array(guesses.length).fill(0);

    function leaf() {
      const fullBlocks = new Array(info.numBlocks);
      const unknownCounts = fixedUnknownCounts.slice();
      const unknownPositions = fixedUnknownPositions.slice();

      for (let b = 0; b < info.numBlocks; b++) {
        if (!guessedBlocks.has(b)) {
          fullBlocks[b] = fixedBlocks[b];
          continue;
        }
        const res = decodeBlock(workBlocks[b], remainingErasures[b], info.eccLen);
        if (!res.ok) return;
        fullBlocks[b] = res.codeword;
        unknownCounts[b] = res.unknownCount;
        if (res.unknownPositions.length) unknownPositions.push({ block: b, positions: res.unknownPositions });
      }

      const evaluated = evaluateFullBlocks(fullBlocks);
      if (!evaluated) return;

      const actualValues = guesses.map(function (g) {
        return fullBlocks[g.block][g.pos];
      });
      const r = makeSolution(actualValues, evaluated);

      if (!seen) seen = new Set();
      const key = Array.from(evaluated.fullData).join(',');
      if (seen.has(key)) return;
      seen.add(key);
      solutions.push(r);
      emitCandidate(r, st, state, {
        searchBits: totalBits,
        searchCandidates: st.total,
        unknownCounts,
        unknownPositions
      });
      if (!chosenUnknownCounts) {
        chosenUnknownCounts = unknownCounts;
        chosenUnknownPositions = unknownPositions;
      }
      if (solutions.length >= maxSolutions) truncated = true;
    }

    function rec(i) {
      if (truncated) return;
      if (i === guesses.length) {
        leaf();
        processed++;
        st.update(processed);
        return;
      }
      const g = guesses[i];
      for (const v of g.candidates) {
        workBlocks[g.block][g.pos] = v;
        guessValues[i] = v;
        rec(i + 1);
        if (truncated) return;
      }
    }

    rec(0);

    if (solutions.length > 0) {
      st.finish(false);
      return resultOk(st, state, solutions, {
        searchBits: totalBits,
        searchCandidates: totalCandidates,
        unknownCounts: chosenUnknownCounts,
        unknownPositions: chosenUnknownPositions,
        truncated
      });
    }
    st.finish(true, '全部猜测候选均未通过 RS/载荷校验');
    return resultFail(st, state, '全部猜测候选均未通过 RS/载荷校验', { searchBits: totalBits });
  }

  function attemptPartial(state, prefix, collectAll) {
    const partialsByBlock = [];
    const allPartials = [];

    for (let b = 0; b < info.numBlocks; b++) {
      const arr = [];
      for (const p of state.erasures[b]) {
        const k = popcount(baseMasks[b][p]);
        if (k <= 0 || k >= 8) continue;
        arr.push({
          block: b,
          pos: p,
          k,
          candidates: candidateValues(state.blocks[b][p], baseMasks[b][p])
        });
      }
      arr.sort(function (a, c) {
        if (a.k !== c.k) return a.k - c.k;
        return a.pos - c.pos;
      });
      partialsByBlock.push(arr);
      for (const g of arr) allPartials.push(g);
    }

    for (let b = 0; b < info.numBlocks; b++) {
      if (partialsByBlock[b].length < state.freeCounts[b]) return null;
    }
    if (allPartials.length === 0) return null;

    const base = [];
    for (let b = 0; b < info.numBlocks; b++) {
      for (let i = 0; i < state.freeCounts[b]; i++) base.push(partialsByBlock[b][i]);
    }

    let baseBits = base.reduce(function (a, g) { return a + g.k; }, 0);

    const baseKeys = new Set(base.map(function (g) { return g.block + ':' + g.pos; }));
    const remaining = allPartials
      .filter(function (g) { return !baseKeys.has(g.block + ':' + g.pos); })
      .sort(function (a, c) {
        if (a.k !== c.k) return a.k - c.k;
        if (a.block !== c.block) return a.block - c.block;
        return a.pos - c.pos;
      });

    const current = base.slice();
    let bits = baseBits;
    let result = null;
    const collected = [];
    const seen = new Set();
    let lastSuccess = null;

    function collect(r) {
      if (!collectAll || !r || r.status !== 'ok') return;
      for (const sol of r.solutions) {
        const key = Array.from(sol.fullData).join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push(sol);
      }
      lastSuccess = r;
    }

    function runCurrent() {
      if (current.length === 0) return null;
      const r = attemptGuessStage(state, current.slice(), prefix);
      result = r;
      collect(r);
      return r;
    }

    if (current.length > 0 && (probeMaxBits === null || bits <= probeMaxBits)) {
      const r = runCurrent();
      if (!collectAll && r && r.status === 'ok') return r;
    }

    for (const g of remaining) {
      current.push(g);
      bits += g.k;
      if (probeMaxBits !== null && bits > probeMaxBits) break;
      const r = runCurrent();
      if (!collectAll && r && r.status === 'ok') return r;
    }

    if (collectAll && collected.length > 0) {
      return resultOk({
        number: lastSuccess.stage,
        label: prefix + '部分位猜测（全部 ' + ((base.length > 0 ? 1 : 0) + remaining.length) + ' 个阶段完成）'
      }, state, collected, {
        searchBits: lastSuccess.searchBits,
        searchCandidates: lastSuccess.searchCandidates,
        unknownCounts: lastSuccess.unknownCounts,
        unknownPositions: lastSuccess.unknownPositions,
        truncated: lastSuccess.truncated
      });
    }
    return result;
  }

  function attemptEnumerate(state, prefix, forceFull) {
    if (state.totalFree === 0) return null;

    // Pick the cheapest free codewords first. A partially marked codeword has
    // fewer than 256 candidates, so this is where bit-level information is
    // reused by the final free-codeword search.
    const enumErasures = state.erasures.map(function (arr) { return arr.slice(); });
    const selectedFree = [];
    let totalBits = 0;
    for (let b = 0; b < info.numBlocks; b++) {
      if (state.freeCounts[b] === 0) continue;
      enumErasures[b].sort(function (a, c) {
        const ka = popcount(baseMasks[b][a]);
        const kc = popcount(baseMasks[b][c]);
        if (ka !== kc) return ka - kc;
        return a - c;
      });
      const free = enumErasures[b].slice(0, state.freeCounts[b]);
      selectedFree[b] = free;
      for (const p of free) totalBits += popcount(baseMasks[b][p]);
    }
    if (forceFull) totalBits = state.totalFree * 8;

    const label = prefix + '自由码字枚举' +
      (forceFull ? ' · 整字节回退' : '') +
      '（' + state.totalFree + ' 个 / ' + totalBits + ' bit）';
    if (probeMaxBits !== null && totalBits > probeMaxBits) {
      const st = createStage(label, 1);
      st.finish(true, 'format 预扫描跳过较大枚举');
      return resultFail(st, state, 'format 预扫描跳过较大枚举', { searchBits: totalBits });
    }

    const totalCandidates = Math.pow(2, totalBits);
    const st = createStage(label, totalCandidates);
    const blockDatas = [];
    const enumBlocks = [];
    const fixedFull = [];
    const unknownCounts = new Array(info.numBlocks).fill(0);
    const unknownPositions = [];

    for (let b = 0; b < info.numBlocks; b++) {
      if (state.freeCounts[b] === 0) {
        const res = decodeBlock(state.blocks[b], state.erasures[b], info.eccLen);
        if (!res.ok) {
          st.finish(true, '块 ' + b + ': ' + res.reason);
          return resultFail(st, state, res.reason, { block: b });
        }
        fixedFull[b] = res.codeword;
        blockDatas[b] = res.codeword.slice(0, info.datLens[b]);
        enumBlocks[b] = { fixed: true, full: res.codeword };
        unknownCounts[b] = res.unknownCount;
        if (res.unknownPositions.length) unknownPositions.push({ block: b, positions: res.unknownPositions });
      } else {
        // Enumeration treats every non-erased module as trusted. A block in
        // this branch must therefore have all of its damaged codewords marked;
        // unknown errors here would be matched by the wrong codeword.
        const prep = prepareEnum(state.blocks[b], enumErasures[b], state.freeCounts[b], info.eccLen);
        if (!prep) {
          st.finish(true, '块 ' + b + ': 枚举预处理失败');
          return resultFail(st, state, '枚举预处理失败', { block: b });
        }
        const lists = selectedFree[b].map(function (p) {
          if (forceFull) {
            const all = new Array(256);
            for (let v = 0; v < 256; v++) all[v] = v;
            return all;
          }
          return candidateValues(state.blocks[b][p], baseMasks[b][p]);
        });
        blockDatas[b] = prep.dataBase.slice();
        enumBlocks[b] = { fixed: false, prep, lists };
      }
    }

    const freeVars = [];
    for (let b = 0; b < info.numBlocks; b++) {
      if (state.freeCounts[b] > 0) {
        for (let i = 0; i < state.freeCounts[b]; i++) {
          freeVars.push({
            block: b,
            index: i,
            coeff: enumBlocks[b].prep.dataCoeff[i],
            candidates: enumBlocks[b].lists[i]
          });
        }
      }
    }

    function reconstructFullBlocks(values) {
      const fulls = [];
      for (let b = 0; b < info.numBlocks; b++) {
        if (state.freeCounts[b] === 0) {
          fulls.push(fixedFull[b].slice());
        } else {
          const prep = enumBlocks[b].prep;
          const full = prep.fullBase.slice();
          let varOffset = 0;
          for (let bb = 0; bb < b; bb++) varOffset += state.freeCounts[bb];
          for (let i = 0; i < state.freeCounts[b]; i++) {
            const x = values[varOffset + i];
            if (x === 0) continue;
            const coeff = prep.coeffs[i];
            for (let p = 0; p < full.length; p++) {
              const c = coeff[p];
              if (c) full[p] ^= mul(x, c);
            }
          }
          fulls.push(full);
        }
      }
      return fulls;
    }

    function evaluate(values) {
      const datas = [];
      for (let b = 0; b < info.numBlocks; b++) {
        let data;
        if (state.freeCounts[b] === 0) {
          data = blockDatas[b].slice();
        } else {
          data = blockDatas[b].slice();
          for (let vi = 0; vi < freeVars.length; vi++) {
            if (freeVars[vi].block !== b) continue;
            const x = values[vi];
            if (x === 0) continue;
            const coeff = freeVars[vi].coeff;
            for (let d = 0; d < info.datLens[b]; d++) {
              const c = coeff[d];
              if (c) data[d] ^= mul(x, c);
            }
          }
        }
        datas.push(data);
      }

      const fullData = new Uint8Array(info.totalData);
      let o = 0;
      for (let b = 0; b < info.numBlocks; b++) {
        fullData.set(datas[b], o);
        o += info.datLens[b];
      }
      const parsed = parseQRData(fullData, version);
      if (!parsed.ok) return null;
      return {
        datas,
        parsed,
        fullData,
        fullBlocks: reconstructFullBlocks(values)
      };
    }

    const solutions = [];
    const values = new Array(freeVars.length).fill(0);
    let truncated = false;
    let processed = 0;

    function rec(i) {
      if (truncated) return;
      if (i === freeVars.length) {
        const r = evaluate(values);
        if (r) {
          const sol = makeSolution(values, r);
          solutions.push(sol);
          emitCandidate(sol, st, state, {
            searchBits: totalBits,
            searchCandidates: totalCandidates,
            unknownCounts,
            unknownPositions
          });
          if (solutions.length >= maxSolutions) truncated = true;
        }
        processed++;
        st.update(processed);
        return;
      }
      for (const v of freeVars[i].candidates) {
        values[i] = v;
        rec(i + 1);
        if (truncated) return;
      }
    }

    rec(0);

    if (solutions.length > 0) {
      st.finish(false);
      return resultOk(st, state, solutions, {
        enumBlocks,
        enumVars: freeVars,
        fixedFull,
        unknownCounts,
        unknownPositions,
        searchBits: totalBits,
        searchCandidates: totalCandidates,
        truncated
      });
    }
    st.finish(true, '枚举了全部候选，但载荷结构/填充都不合法');
    return resultFail(st, state, '枚举了全部候选，但载荷结构/填充都不合法', {
      enumBlocks,
      enumVars: freeVars,
      fixedFull,
      unknownCounts,
      unknownPositions,
      searchBits: totalBits
    });
  }

  function runStaged(padStart, prefix) {
    const state = makeState(padStart);

    if (!exhaustive) {
      const combined = attemptCombined(state, prefix);
      if (combined.status === 'ok') return combined;

      const partial = attemptPartial(state, prefix);
      if (partial && partial.status === 'ok') return partial;

      let enumerated = attemptEnumerate(state, prefix);
      if (enumerated && enumerated.status === 'ok') return enumerated;

      // If the restricted candidate lists failed, retry with the conservative
      // full-byte candidates. There is no search limit; this can take a very
      // long time, but progress/ETA and cancel remain available.
      if (enumerated && enumerated.status === 'fail' &&
          enumerated.totalFree > 0 &&
          enumerated.searchBits < enumerated.totalFree * 8) {
        const full = attemptEnumerate(state, prefix, true);
        if (full && full.status === 'ok') return full;
        if (full && full.status === 'fail') enumerated = full;
      }

      if (enumerated && enumerated.status === 'fail') return enumerated;
      if (partial && partial.status === 'fail') return partial;
      return combined;
    }

    const solutionLists = [];
    let lastSuccess = null;
    let lastFailure = null;
    function collect(r) {
      if (!r) return;
      if (r.status === 'ok') {
        solutionLists.push(r.solutions);
        lastSuccess = r;
      } else {
        lastFailure = r;
      }
    }

    collect(attemptCombined(state, prefix));
    collect(attemptPartial(state, prefix, true));

    let enumerated = attemptEnumerate(state, prefix);
    collect(enumerated);
    let full = null;
    if (enumerated && enumerated.totalFree > 0 &&
        enumerated.searchBits < enumerated.totalFree * 8) {
      full = attemptEnumerate(state, prefix, true);
      collect(full);
      if (full && full.status === 'fail') enumerated = full;
    }

    const solutions = mergeSolutionArrays(solutionLists);
    if (solutions.length > 0) {
      return resultOk({
        number: lastSuccess.stage,
        label: prefix + '全部阶段穷举完成'
      }, state, solutions, {
        searchBits: lastSuccess.searchBits,
        searchCandidates: lastSuccess.searchCandidates,
        unknownCounts: lastSuccess.unknownCounts,
        unknownPositions: lastSuccess.unknownPositions,
        truncated: !!lastSuccess.truncated
      });
    }

    if (enumerated && enumerated.status === 'fail') return enumerated;
    if (lastFailure) return lastFailure;
    return lastSuccess || resultFail(null, state, '没有找到候选');
  }

  // Optional padding inference needs block 0 to be directly decodable.
  let padStart = null;
  let padAssumedSingle = false;
  if (opts.inferPadding) {
    if (rawFree[0] === 0) {
      const r0 = decodeBlock(baseBlocks[0], baseErasures[0], info.eccLen);
      if (r0.ok) {
        const inf = inferPaddingStart(r0.codeword.slice(0, info.datLens[0]), version, info.totalData);
        if (inf) {
          padStart = inf.startByte;
          padAssumedSingle = inf.assumedSingle;
        }
      }
    }
  }

  let result = runStaged(padStart, (opts.stageLabelPrefix || '') + (padStart !== null ? '填充约束 · ' : ''));
  let paddingUsed = padStart !== null;
  let fallback = null;

  if (padStart !== null && (exhaustive || result.status !== 'ok')) {
    fallback = runStaged(null, (opts.stageLabelPrefix || '') + '无填充约束 · ');
    if (fallback.status === 'ok') {
      if (exhaustive && result.status === 'ok') {
        result = mergeOkResults(result, fallback,
          (opts.stageLabelPrefix || '') + '全部阶段穷举完成（填充与无填充）');
        paddingUsed = true;
      } else {
        result = fallback;
        paddingUsed = false;
      }
    }
  }

  if (result.status !== 'ok') {
    return {
      ok: false,
      status: result.status,
      message: result.reason || '修复失败',
      version,
      ecl,
      eclBits: fmt.eclBits,
      mask,
      format: fmt,
      formatBruteForced,
      totalCodewords,
      numBlocks: info.numBlocks,
      eccLen: info.eccLen,
      datLens: info.datLens,
      rawFreeCounts: rawFree,
      rawTotalFree,
      result,
      fallback,
      paddingUsed,
      searchStage: result.stage,
      searchStageLabel: result.stageLabel,
      unknownCounts: result.unknownCounts || new Array(info.numBlocks).fill(0),
      unknownPositions: result.unknownPositions || []
    };
  }

  const chosen = result;
  const uniqueSolutions = mergeSolutionArrays([chosen.solutions]);
  const solutionList = uniqueSolutions.map(function (sol) {
    return {
      values: sol.values,
      text: sol.text,
      segments: sol.segments,
      fullData: sol.fullData,
      fullBlocks: sol.fullBlocks,
      maskEval: sol.maskEval,
      maskMatch: sol.maskMatch
    };
  });
  // Mask equality is only a heuristic, but it is a much better default than
  // arbitrary enumeration order when more than one valid payload exists.
  solutionList.sort(function (a, b) {
    if (a.maskMatch === b.maskMatch) return 0;
    return a.maskMatch ? -1 : 1;
  });
  const first = solutionList[0];
  const repairedGrid = regenerateMatrix(version, fmt.eclBits, first.maskEval.bestMask, first.fullBlocks);
  const repairedGridOriginalMask = regenerateMatrix(version, fmt.eclBits, mask, first.fullBlocks);

  const unknownCounts = chosen.unknownCounts || new Array(info.numBlocks).fill(0);
  const totalUnknownErrors = unknownCounts.reduce(function (a, b) { return a + b; }, 0);

  return {
    ok: true,
    status: 'ok',
    message: '解码成功',
    version,
    ecl,
    eclBits: fmt.eclBits,
    mask,
    format: fmt,
    formatBruteForced,
    totalCodewords,
    numBlocks: info.numBlocks,
    eccLen: info.eccLen,
    datLens: info.datLens,
    rawFreeCounts: rawFree,
    rawTotalFree,
    freeCounts: chosen.freeCounts,
    totalFree: chosen.totalFree,
    paddingUsed,
    paddingInfo: padStart !== null ? { startByte: padStart, assumedSingle: padAssumedSingle } : null,
    solutions: solutionList.length,
    truncated: chosen.truncated,
    solutionList,
    solutionValues: solutionList.map(function (s) { return s.values; }),
    text: first.text,
    segments: first.segments,
    fullData: first.fullData,
    maskEvaluation: first.maskEval,
    maskMatch: first.maskMatch,
    regeneratedBestMask: first.maskEval.bestMask,
    result: chosen,
    fallback,
    unknownCounts,
    unknownPositions: chosen.unknownPositions || [],
    totalUnknownErrors,
    searchStage: chosen.stage,
    searchStageLabel: chosen.stageLabel,
    searchStageCount: chosen.stageCount,
    searchBits: chosen.searchBits || 0,
    searchCandidates: chosen.searchCandidates || 1,
    repairedGrid,
    repairedGridOriginalMask
  };
}

/**
 * Public entry point. If the two format-bit copies cannot be read or agree,
 * try all 4 ECL x 8 mask combinations. The two nearest candidates reported by
 * readFormat() are tried first, then the remaining combinations.
 */
function decodeQR(grid, damage, N, opts) {
  opts = opts || {};
  const version = (N - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40) {
    return { ok: false, status: 'bad_size', message: '网格尺寸不是合法 QR 版本' };
  }

  const fmt = readFormat(grid, N);
  const forceFormatBrute = opts.forceFormatBrute === true;
  if (fmt.ok && !forceFormatBrute) return decodeWithFormat(grid, damage, N, opts, null);
  if (!fmt.ok && !forceFormatBrute && opts.bruteForceFormat === false) {
    return { ok: false, status: 'bad_format', message: fmt.reason || '格式位无法解码', format: fmt };
  }

  const order = [];
  const seen = new Set();
  function addData(data) {
    if (!Number.isInteger(data) || data < 0 || data > 31 || seen.has(data)) return;
    seen.add(data);
    order.push(data);
  }
  addData(fmt.data1);
  addData(fmt.data2);
  for (let data = 0; data < 32; data++) addData(data);

  // First probe every format combination in a bounded, non-exhaustive mode.
  // This prevents a slow exhaustive search under one format from blocking the
  // remaining format combinations. The chosen format is then searched
  // exhaustively with the original options.
  let chosen = null;
  let last = null;
  for (let i = 0; i < order.length; i++) {
    const data = order[i];
    const eclBits = (data >> 3) & 3;
    const mask = data & 7;
    const probeOpts = Object.assign({}, opts, {
      exhaustive: false,
      maxSolutions: 1,
      probeMaxBits: 16,
      onCandidate: null,
      stageLabelPrefix: 'format 预扫描 ' + eclBits + '/' + mask + ' · '
    });
    const probe = decodeWithFormat(grid, damage, N, probeOpts, {
      eclBits,
      mask,
      bruteForced: true,
      raw1: fmt.raw1,
      raw2: fmt.raw2,
      data1: fmt.data1,
      data2: fmt.data2
    });
    last = probe;
    if (!chosen && probe.ok) chosen = { eclBits, mask, data };
    if (chosen && !forceFormatBrute) break;
  }

  // If no quick probe produced a candidate, still use the readable format (or
  // the nearest format candidate) for the full search instead of giving up.
  if (!chosen) {
    const fallbackData = fmt.ok ? ((fmt.eclBits << 3) | fmt.mask) : order[0];
    if (Number.isInteger(fallbackData) && fallbackData >= 0 && fallbackData <= 31) {
      chosen = {
        eclBits: (fallbackData >> 3) & 3,
        mask: fallbackData & 7,
        data: fallbackData
      };
    }
  }

  if (chosen) {
    const finalOpts = Object.assign({}, opts, {
      stageLabelPrefix: '格式穷举 ' + chosen.eclBits + '/' + chosen.mask + ' · '
    });
    const finalResult = decodeWithFormat(grid, damage, N, finalOpts, {
      eclBits: chosen.eclBits,
      mask: chosen.mask,
      bruteForced: true,
      raw1: fmt.raw1,
      raw2: fmt.raw2,
      data1: fmt.data1,
      data2: fmt.data2
    });
    finalResult.formatForcedByOption = forceFormatBrute;
    finalResult.formatBitsReadable = fmt.ok;
    return finalResult;
  }

  return {
    ok: false,
    status: 'bad_format',
    message: (fmt.reason || '格式位可读，但强制穷举均未通过') + '；已尝试 ECL/mask 全部组合，均未通过',
    format: fmt,
    formatBruteForced: true,
    formatBruteTried: order.length,
    formatBrutePrescanned: true,
    lastAttempt: last
  };
}

module.exports = { decodeQR };
