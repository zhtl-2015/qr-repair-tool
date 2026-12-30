(function () {
  'use strict';
  const LEVELS = ['L', 'M', 'Q', 'H'];

  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const preview = document.getElementById('preview');
  const pctx = preview.getContext('2d');
  const $ = function (id) { return document.getElementById(id); };

  let img = null, lum = null, imgW = 0, imgH = 0;
  let geom = null, grid = null, damage = null, darkness = null;
  let threshold = 80, zoom = 1;
  let mode = 'toggle';
  let dragging = false, paintValue = 0, lastCell = -1, hover = null;
  let dragMode = 'toggle';
  let rectStart = null, rectEnd = null;
  let lastResult = null;
  let drawPending = false;
  let selectedSolutionIndex = -1;
  let currentPreviewGrid = null;
  let filteredSolutionIndices = [];
  let worker = null;
  let workerUrl = null;
  let activeRequestId = 0;
  let workerSeq = 0;
  let progressLines = [];
  let streamSolutions = [];
  let streamMeta = null;
  let streamFlushTimer = null;
  let streaming = false;
  let estimatedBits = null;
  let estimatedTotal = null;
  let overallDone = 0;
  let decodeStartedAt = 0;
  let runningSearch = false;
  let imageReady = false;
  let dragDepth = 0;

  function setStatus(text, cls) {
    const el = $('status');
    el.textContent = text;
    el.className = cls ? cls : '';
  }
  function fmtPow(n) {
    if (n <= 4) return Math.pow(256, n).toLocaleString('en-US');
    return Math.pow(256, n).toExponential(2) + '（256^' + n + '）';
  }
  function fmtCount(n) {
    return Number(n).toLocaleString('en-US');
  }
  function fmtEta(ms) {
    if (ms === Infinity || ms === -Infinity) return '极长';
    if (ms === null || ms === undefined || !isFinite(ms)) return '估计中';
    return fmtDuration(ms);
  }
  function fmtDuration(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '估计中';
    if (ms < 1000) return Math.max(1, Math.round(ms)) + ' ms';
    const s = ms / 1000;
    if (s < 60) return s.toFixed(1) + ' 秒';
    const m = s / 60;
    if (m < 60) return Math.floor(m) + ' 分 ' + Math.round((m % 1) * 60) + ' 秒';
    const h = m / 60;
    if (h < 24) return Math.floor(h) + ' 小时 ' + Math.round((h % 1) * 60) + ' 分';
    return (h / 24).toFixed(1) + ' 天';
  }
  function resetStreamState() {
    if (streamFlushTimer) {
      clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
    streamSolutions = [];
    streamMeta = null;
    streaming = false;
  }
  function resetProgress() {
    resetStreamState();
    progressLines = [];
    $('progressLog').textContent = '';
    $('progressStage').textContent = '阶段：尚未开始';
    $('progressPercent').textContent = '0%';
    $('progressFill').style.width = '0%';
    $('progressMeta').textContent = '';
    $('estimate').textContent = '预估计算量（最坏情况）：—';
    estimatedBits = null;
    estimatedTotal = null;
    overallDone = 0;
    decodeStartedAt = 0;
  }
  function handleEstimate(est) {
    if (!est || est.unavailable) {
      estimatedBits = null;
      estimatedTotal = null;
      $('estimate').textContent = '预估计算量（最坏情况）：无法估算（format bits 无法读取且未开启穷举）';
      return;
    }
    estimatedBits = est.bits;
    estimatedTotal = est.bits <= 1023 ? Math.pow(2, est.bits) : Infinity;
    $('estimate').textContent = '预估计算量（最坏情况）：2^' + est.bits +
      (est.formatTrials > 1 ? '（含 format 穷举 ' + est.formatTrials + ' 种）' : '');
  }
  function buildStreamingResult() {
    const m = streamMeta;
    const unknownCounts = m.unknownCounts || [];
    const totalUnknown = unknownCounts.reduce(function (a, b) { return a + b; }, 0);
    return {
      ok: true,
      status: 'streaming',
      streaming: true,
      version: m.version,
      ecl: m.ecl,
      eclBits: m.eclBits,
      mask: m.mask,
      formatBruteForced: !!m.formatBruteForced,
      formatForcedByOption: !!m.formatForcedByOption,
      formatBitsReadable: !!m.formatBitsReadable,
      numBlocks: m.numBlocks,
      eccLen: m.eccLen,
      datLens: m.datLens,
      rawFreeCounts: m.rawFreeCounts,
      rawTotalFree: m.rawTotalFree,
      freeCounts: m.freeCounts,
      totalFree: m.totalFree,
      erasureCounts: m.erasureCounts,
      paddingUsed: m.paddingUsed,
      paddingInfo: m.paddingInfo,
      solutionList: streamSolutions,
      solutions: streamSolutions.length,
      truncated: false,
      searchStage: m.stage,
      searchStageLabel: m.stageLabel,
      searchStageCount: m.stageCount,
      searchBits: m.searchBits,
      searchCandidates: m.searchCandidates,
      unknownCounts: unknownCounts,
      totalUnknownErrors: totalUnknown,
      _ms: m.elapsedMs
    };
  }
  function flushStream() {
    streamFlushTimer = null;
    if (!streaming || !streamMeta) return;
    lastResult = buildStreamingResult();
    renderCandidateList();
  }
  function scheduleStreamFlush() {
    if (streamFlushTimer) return;
    streamFlushTimer = setTimeout(flushStream, 80);
  }
  function markStreamStopped() {
    if (lastResult && lastResult.streaming) {
      lastResult.streaming = false;
      lastResult.cancelled = true;
      renderCandidateList();
    }
  }
  function appendProgressLine(text) {
    progressLines.push(text);
    if (progressLines.length > 200) progressLines.shift();
    $('progressLog').textContent = progressLines.join('\n');
    $('progressLog').scrollTop = $('progressLog').scrollHeight;
  }
  function updateAnnotationControls() {
    const editable = imageReady && !runningSearch;
    ['btnAutoGrid', 'btnAutoBits', 'btnAutoDamage', 'btnClearDamage', 'btnReset'].forEach(function (id) {
      $(id).disabled = !editable;
    });
    $('btnDecode').disabled = runningSearch || !imageReady;
    $('btnCancel').disabled = !runningSearch;
    $('thr').disabled = runningSearch;
    $('fileInput').disabled = runningSearch;
    canvas.style.cursor = runningSearch ? 'not-allowed' : 'crosshair';
    const fileLabel = $('fileInput').closest('label');
    if (fileLabel) fileLabel.classList.toggle('disabled', runningSearch);
  }
  function setRunning(running) {
    runningSearch = !!running;
    updateAnnotationControls();
  }
  function setImageReady(ready) {
    imageReady = !!ready;
    $('canvasWrap').classList.toggle('has-image', !!ready);
    updateAnnotationControls();
  }
  function cancelWorker(showMessage) {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (workerUrl) {
      URL.revokeObjectURL(workerUrl);
      workerUrl = null;
    }
    setRunning(false);
    if (showMessage) {
      markStreamStopped();
      setStatus('已取消后台搜索，保留已发现的候选。', 'warn');
      $('progressStage').textContent = '阶段：已取消';
      $('progressMeta').textContent = '已取消';
    }
  }
  function handleProgress(p) {
    $('progressStage').textContent = '阶段 ' + p.stage + ' · ' + p.label;
    $('progressPercent').textContent = p.percent + '%';
    $('progressFill').style.width = p.percent + '%';

    if (p.done) overallDone += p.total;
    const overallProcessed = overallDone + (p.done ? 0 : p.processed);
    let worstEta = null;
    if (estimatedTotal !== null && decodeStartedAt > 0 && overallProcessed > 0) {
      const elapsed = performance.now() - decodeStartedAt;
      const speed = overallProcessed / Math.max(1, elapsed); // candidates per ms
      if (estimatedTotal === Infinity) {
        worstEta = Infinity;
      } else {
        const remaining = Math.max(0, estimatedTotal - overallProcessed);
        worstEta = remaining / speed;
      }
    }

    let meta = '已用 ' + fmtDuration(p.elapsedMs);
    if (p.total > 0) meta += ' · 已处理 ' + fmtCount(p.processed) + ' / ' + fmtCount(p.total) + ' 个候选';
    if (!p.done) {
      if (p.etaMs !== null && p.etaMs !== undefined) meta += ' · 本阶段剩余 ' + fmtEta(p.etaMs);
      else if (p.processed > 0) meta += ' · 本阶段剩余估计中';
      if (estimatedBits !== null) {
        if (worstEta !== null) meta += ' · 最坏情况剩余 ' + fmtEta(worstEta);
        else meta += ' · 最坏情况估计中';
      }
    }
    $('progressMeta').textContent = meta;
    if (p.done) {
      const tail = (p.failed ? '失败' : '成功') + (p.reason ? '（' + p.reason + '）' : '');
      appendProgressLine('阶段 ' + p.stage + ' · ' + p.label + ' · 100% · ' + tail + ' · ' + fmtDuration(p.elapsedMs));
    }
  }
  function countDamage() {
    if (!damage) return 0;
    let c = 0;
    for (let i = 0; i < damage.length; i++) if (damage[i]) c++;
    return c;
  }
  function markDamageRect(a, b) {
    if (!damage || !geom || !a || !b) return false;
    const r0 = Math.min(a.r, b.r), r1 = Math.max(a.r, b.r);
    const c0 = Math.min(a.c, b.c), c1 = Math.max(a.c, b.c);
    let changed = false;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const idx = r * geom.N + c;
        if (!damage[idx]) {
          damage[idx] = 1;
          changed = true;
        }
      }
    }
    return changed;
  }
  function clearPreview() {
    pctx.clearRect(0, 0, preview.width, preview.height);
    pctx.fillStyle = '#fff';
    pctx.fillRect(0, 0, preview.width, preview.height);
    $('previewNote').textContent = '成功解码后，这里会渲染一个去掉网格的干净二维码（含右下角 alignment 定位图案）。';
    $('btnAdopt').disabled = true;
    $('btnDownload').disabled = true;
    currentPreviewGrid = null;
  }
  function clearCandidateSelect() {
    const sel = $('candidateSelect');
    sel.innerHTML = '';
    const opt = document.createElement('option');
    opt.textContent = '尚未解码';
    sel.appendChild(opt);
    sel.disabled = true;
    sel.value = '';
    $('candidateRow').style.display = 'none';
    $('candidateSelectHint').style.display = 'none';
    $('candidateBanner').style.display = 'none';
    selectedSolutionIndex = -1;
    filteredSolutionIndices = [];
  }
  function invalidateResult(msg) {
    cancelWorker(false);
    resetProgress();
    lastResult = null;
    clearPreview();
    clearCandidateSelect();
    if (msg) setStatus(msg, '');
  }
  function updateInfo() {
    if (!geom) { $('info').textContent = ''; return; }
    let s = '版本 ' + ((geom.N - 17) / 4) + ' · ' + geom.N + '×' + geom.N + ' · 模块 ' +
            geom.sx.toFixed(2) + 'px · 定位得分 ' + (geom.ratio || 0).toFixed(2);
    const fmt = QRCore.readFormat(grid, geom.N);
    if (fmt.ok) s += ' · 纠错 ' + LEVELS[fmt.ecl] + ' · mask ' + fmt.mask + ' · 格式位误差 ' + fmt.dist;
    else s += ' · 格式位无法解码';
    s += ' · 损坏格 ' + countDamage();
    $('info').textContent = s;
  }

  function isImageFile(file) {
    if (!file) return false;
    if (/^image\//.test(file.type || '')) return true;
    return /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file.name || '');
  }
  function loadFile(file) {
    if (runningSearch) {
      setStatus('搜索进行中，先取消或等待完成后再换图。', 'warn');
      return;
    }
    if (!isImageFile(file)) {
      setStatus('请选择或拖入图片文件（PNG / JPG / WebP / SVG）。', 'err');
      return;
    }
    const url = URL.createObjectURL(file);
    loadImage(url);
    setTimeout(function () { URL.revokeObjectURL(url); }, 15000);
  }
  function hasFileDrag(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    for (let i = 0; i < dt.types.length; i++) {
      if (dt.types[i] === 'Files') return true;
    }
    return false;
  }
  function clearDropHighlight() {
    dragDepth = 0;
    $('canvasWrap').classList.remove('drop-active');
  }

  function loadImage(src) {
    const im = new Image();
    im.onload = function () {
      img = im;
      imgW = im.naturalWidth; imgH = im.naturalHeight;
      const oc = document.createElement('canvas');
      oc.width = imgW; oc.height = imgH;
      const octx = oc.getContext('2d', { willReadFrequently: true });
      octx.drawImage(im, 0, 0);
      const data = octx.getImageData(0, 0, imgW, imgH).data;
      lum = new Uint8Array(imgW * imgH);
      for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
        lum[i] = Math.round((data[p] + data[p + 1] + data[p + 2]) / 3);
      }
      try {
        detectGeometry();
        sampleGrid();
      } catch (e) {
        console.error(e);
        setStatus('自动定位网格失败: ' + e.message + '。请换一张对比更明显的图片。', 'err');
        return;
      }
      damage = new Uint8Array(geom.N * geom.N);
      invalidateResult('');
      setImageReady(true);
      fitImageToView();
      draw();
      updateInfo();
      setStatus('已自动定位网格。请在右侧选择“标记损坏”并手动涂出损坏区，然后点击“开始识别 / 递进修复”。', '');
    };
    im.onerror = function () { setStatus('图片加载失败。', 'err'); };
    im.src = src;
  }

  function detectGeometry() {
    geom = QRImage.detectGeometry(lum, imgW, imgH);
  }

  function sampleGrid() {
    const sampled = QRImage.sampleGrid(lum, imgW, imgH, geom, threshold);
    grid = sampled.grid;
    darkness = sampled.darkness;
  }

  function autoMarkDamage() {
    damage = QRImage.autoMarkDamage(darkness, geom.N, threshold);
    invalidateResult();
    draw();
    updateInfo();
    setStatus('自动标记了 ' + countDamage() + ' 个损坏格。自动结果只是起点；请检查并手动补涂或右键清除。', '');
  }

  function cellFromEvent(e) {
    if (!geom) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = (e.clientX - rect.left) * (canvas.width / rect.width) / zoom;
    const y = (e.clientY - rect.top) * (canvas.height / rect.height) / zoom;
    const c = Math.floor((x - geom.x0) / geom.sx);
    const r = Math.floor((y - geom.y0) / geom.sy);
    if (r < 0 || r >= geom.N || c < 0 || c >= geom.N) return null;
    return { r: r, c: c };
  }
  function idxOf(cell) { return cell.r * geom.N + cell.c; }

  function scheduleDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(function () { drawPending = false; draw(); });
  }

  function draw() {
    if (!img || !geom) return;
    const W = Math.round(imgW * zoom), H = Math.round(imgH * zoom);
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);

    const N = geom.N, x0 = geom.x0, y0 = geom.y0, sx = geom.sx, sy = geom.sy;

    // damage fill
    if (damage) {
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (!damage[r * N + c]) continue;
        ctx.fillStyle = 'rgba(239,68,68,0.24)';
        ctx.fillRect((x0 + c * sx) * zoom, (y0 + r * sy) * zoom, sx * zoom, sy * zoom);
      }
    }
    // grid
    ctx.strokeStyle = 'rgba(20,30,50,0.42)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= N; k++) {
      const x = Math.round((x0 + k * sx) * zoom) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, y0 * zoom); ctx.lineTo(x, (y0 + N * sy) * zoom); ctx.stroke();
      const y = Math.round((y0 + k * sy) * zoom) + 0.5;
      ctx.beginPath(); ctx.moveTo(x0 * zoom, y); ctx.lineTo((x0 + N * sx) * zoom, y); ctx.stroke();
    }
    // dots
    const rad = Math.max(1.2, Math.min(3.4, sx * zoom * 0.10));
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const cx = (x0 + (c + 0.5) * sx) * zoom;
      const cy = (y0 + (r + 0.5) * sy) * zoom;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      if (grid[r * N + c]) {
        ctx.fillStyle = 'rgba(0,0,0,0.58)';
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.62)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.16)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    }
    // rectangle selection preview
    if (dragMode === 'rect' && dragging && rectStart && rectEnd) {
      const r0 = Math.min(rectStart.r, rectEnd.r);
      const r1 = Math.max(rectStart.r, rectEnd.r);
      const c0 = Math.min(rectStart.c, rectEnd.c);
      const c1 = Math.max(rectStart.c, rectEnd.c);
      const rx = (x0 + c0 * sx) * zoom;
      const ry = (y0 + r0 * sy) * zoom;
      const rw = (c1 - c0 + 1) * sx * zoom;
      const rh = (r1 - r0 + 1) * sy * zoom;
      ctx.save();
      ctx.fillStyle = 'rgba(239,68,68,0.20)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = 'rgba(220,38,38,0.95)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
      ctx.restore();
    }
    // hover
    if (hover) {
      ctx.strokeStyle = 'rgba(37,99,235,0.95)';
      ctx.lineWidth = 2;
      ctx.strokeRect((x0 + hover.c * sx) * zoom + 1, (y0 + hover.r * sy) * zoom + 1, sx * zoom - 2, sy * zoom - 2);
    }
  }

  function drawPreview(gridIn) {
    const N = geom.N;
    const size = preview.width;
    pctx.fillStyle = '#fff';
    pctx.fillRect(0, 0, size, size);
    const quiet = 4;
    const cell = Math.max(1, Math.floor(size / (N + 2 * quiet)));
    const total = (N + 2 * quiet) * cell;
    const ox = Math.floor((size - total) / 2);
    const oy = Math.floor((size - total) / 2);
    pctx.fillStyle = '#000';
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      if (gridIn[r * N + c]) pctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
    }
  }

  function hexByte(v) { return '0x' + (v & 255).toString(16).padStart(2, '0'); }

  function updatePreviewForSelected() {
    if (!lastResult || !lastResult.ok || selectedSolutionIndex < 0) { clearPreview(); return; }
    const sol = lastResult.solutionList[selectedSolutionIndex];
    if (!sol) { clearPreview(); return; }
    const useOriginalMask = $('previewOriginalMask').checked;
    const maskToUse = useOriginalMask ? lastResult.mask : sol.maskEval.bestMask;
    const g = QRCore.regenerateMatrix(lastResult.version, lastResult.eclBits, maskToUse, sol.fullBlocks);
    if (!g) { clearPreview(); return; }
    currentPreviewGrid = g;
    drawPreview(g);
    $('btnAdopt').disabled = false;
    $('btnDownload').disabled = false;
    $('previewNote').textContent = '候选 #' + (selectedSolutionIndex + 1) +
      ' · 生成器最优 mask ' + sol.maskEval.bestMask + '（分数 ' + sol.maskEval.bestScore + '）' +
      ' · 原图 mask ' + lastResult.mask + (sol.maskMatch ? ' ✓ 相同' : ' ✗ 不同') +
      ' · 8 个 mask 罚分 [' + sol.maskEval.scores.join(', ') + ']' +
      ' · 当前预览使用' + (useOriginalMask ? '原图掩码' : '生成器最优掩码') + '。';
  }

  function renderCandidateList() {
    if (!lastResult || !lastResult.ok) return;
    const streamingNow = !!lastResult.streaming;
    const cancelled = !!lastResult.cancelled;
    const all = lastResult.solutionList || [];
    const rules = {
      textContains: $('filterText').value || '',
      printable: $('filterPrintable').checked,
      ascii: $('filterAscii').checked,
      httpUrl: $('filterUrl').checked,
      maskMatch: $('filterMask').checked
    };
    const formatBruteForced = !!lastResult.formatBruteForced;
    $('filterMask').disabled = formatBruteForced;
    const idxs = [];
    let maskMatchCount = 0;
    let hiddenByMask = 0;
    const rulesWithoutMask = Object.assign({}, rules, { maskMatch: false });
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if (s.maskMatch) maskMatchCount++;
      if (!QRFilters.passesSolution(s, rules, formatBruteForced)) {
        if (rules.maskMatch && !formatBruteForced && !s.maskMatch &&
            QRFilters.passesSolution(s, rulesWithoutMask, false)) {
          hiddenByMask++;
        }
        continue;
      }
      idxs.push(i);
    }
    filteredSolutionIndices = idxs;
    const lines = [];
    if (cancelled) lines.push('⏹ 已取消：已找到 ' + all.length + ' 个候选');
    else if (streamingNow) lines.push('🔎 搜索中：已发现 ' + all.length + ' 个候选');
    else lines.push('✅ 修复成功');
    lines.push('版本 ' + lastResult.version + ' · 纠错 ' + LEVELS[lastResult.ecl] + ' · 原图 mask ' + lastResult.mask);
    if (lastResult.formatBruteForced) {
      if (lastResult.formatForcedByOption) {
        lines.push('格式位: ' + (lastResult.formatBitsReadable ? '已读取，' : '无法读取，') +
          '按选项强制穷举 ECL/mask 后使用当前格式；mask 匹配规则已忽略。');
      } else {
        lines.push('格式位: 无法直接读取，已穷举 ECL/mask；原图 mask 不可信，mask 匹配规则已忽略。');
      }
    }
    if (lastResult.searchStage) {
      lines.push((streamingNow ? '当前阶段: ' : cancelled ? '停止阶段: ' : '成功阶段: ') +
        '阶段 ' + lastResult.searchStage + ' · ' + (lastResult.searchStageLabel || ''));
    }
    lines.push('RS 结构: ' + lastResult.numBlocks + ' 块，每块 ECC ' + lastResult.eccLen + ' 个码字；数据块长度 [' + lastResult.datLens.join(', ') + ']');
    const erasureCounts = lastResult.erasureCounts ||
      (lastResult.result && lastResult.result.erasures
        ? lastResult.result.erasures.map(function (e) { return e.length; })
        : []);
    lines.push('损坏格映射到块后的擦除数: [' + erasureCounts.join(', ') + ']');
    if (lastResult.totalUnknownErrors) {
      lines.push('未标注但由 ECC 自动纠正的未知码字数: [' + (lastResult.unknownCounts || []).join(', ') + '] → 共 ' + lastResult.totalUnknownErrors + ' 个');
    }
    lines.push('原始超出 ECC 的自由码字数: [' + lastResult.freeCounts.join(', ') + '] → ' + lastResult.totalFree + ' 个（按整字节枚举约 ' + fmtPow(lastResult.totalFree) + ' 种）');
    lines.push((streamingNow || cancelled ? '当前/最后阶段搜索的候选数: ' : '成功阶段实际搜索的候选数: ') +
      fmtCount(lastResult.searchCandidates || 1) + ' 个' + (lastResult.searchBits ? '（' + lastResult.searchBits + ' 个猜测位）' : ''));
    if (lastResult.rawFreeCounts) lines.push('应用填充约束前自由码字数: [' + lastResult.rawFreeCounts.join(', ') + '] → ' + fmtPow(lastResult.rawTotalFree) + ' 种');
    lines.push('通过 RS+结构校验的候选总数: ' + all.length + (lastResult.truncated ? '（达到收集上限，可能还有更多）' : ''));
    lines.push('其中重生成最优 mask 与原图相同的: ' + maskMatchCount + (formatBruteForced ? '（mask 规则已忽略）' : ''));
    lines.push('当前筛选显示: ' + idxs.length + ' 个');
    if (lastResult.paddingUsed) {
      lines.push('填充字节约束: 已使用（从数据字节 ' + lastResult.paddingInfo.startByte + ' 开始' + (lastResult.paddingInfo.assumedSingle ? '，单段假设' : '') + '）');
    } else {
      lines.push('填充字节约束: 未采用' + (lastResult.paddingInfo ? '（推断成功但在该约束下失败，已回退到无约束枚举）' : '（未启用或无法推断）'));
    }
    lines.push((streamingNow ? '当前用时: ' : cancelled ? '已用时: ' : '耗时: ') +
      (lastResult._ms === undefined ? '?' : lastResult._ms) + ' ms');
    if (streamingNow) lines.push('搜索仍在后台继续穷举后续阶段，结果会实时追加；需要确认当前候选可调整筛选，确认后点“取消”可保留当前候选并停止。');
    lines.push('');
    lines.push('所有通过校验的候选（优先 mask 匹配，其次按枚举顺序）:');
    if (idxs.length === 0) {
      lines.push('  （当前筛选条件下没有候选）');
    } else {
      for (let k = 0; k < idxs.length; k++) {
        const i = idxs[k];
        const s = all[i];
        lines.push('#' + (i + 1) + '  free=[' + (s.values.length ? s.values.map(hexByte).join(', ') : '') + ']  mask ' + s.maskEval.bestMask + '→' + lastResult.mask + (s.maskMatch ? ' ✓' : ' ✗') + '  score=' + s.maskEval.bestScore);
        lines.push('   ' + s.text);
      }
    }
    if (hiddenByMask > 0) {
      lines.push('');
      lines.push('提示: 有 ' + hiddenByMask + ' 个候选仅因 mask 与原图不同而被隐藏。原二维码可能使用了非最优/强制 mask，这不代表载荷错误；关闭 mask 规则即可查看。');
    }
    $('out').textContent = lines.join('\n');

    const banner = $('candidateBanner');
    if (all.length > 0 && (streamingNow || cancelled)) {
      banner.style.display = '';
      banner.innerHTML = streamingNow
        ? '<b>已找到候选，但后台仍在继续穷举后续阶段。</b>请先调整筛选条件确认是否为需要的结果；确认后可先采用/下载，再点“取消”或关闭程序，否则请继续等待。'
        : '<b>搜索已停止，保留已发现的候选。</b>请调整筛选条件查看结果。';
    } else {
      banner.style.display = 'none';
    }

    const sel = $('candidateSelect');
    sel.innerHTML = '';
    if (idxs.length === 0) {
      const opt = document.createElement('option');
      opt.textContent = '无符合筛选的候选';
      sel.appendChild(opt);
      sel.disabled = true;
      $('candidateRow').style.display = 'none';
      $('candidateSelectHint').style.display = 'none';
      selectedSolutionIndex = -1;
      clearPreview();
    } else {
      for (let k = 0; k < idxs.length; k++) {
        const i = idxs[k];
        const s = all[i];
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = '#' + (i + 1) + ' · mask ' + s.maskEval.bestMask + '/' + lastResult.mask + (s.maskMatch ? ' ✓' : ' ✗') + ' · ' + s.text.slice(0, 70);
        sel.appendChild(opt);
      }
      sel.disabled = false;
      $('candidateRow').style.display = idxs.length > 1 ? '' : 'none';
      $('candidateSelectHint').style.display = idxs.length > 1 ? '' : 'none';
      if (!idxs.includes(selectedSolutionIndex)) selectedSolutionIndex = idxs[0];
      sel.value = String(selectedSolutionIndex);
      updatePreviewForSelected();
    }
    if (cancelled) {
      setStatus('已取消后台搜索，保留已发现 ' + all.length + ' 个候选。请调整筛选条件查看。', 'warn');
    } else if (streamingNow) {
      if (idxs.length === 0) {
        setStatus('搜索中：已发现 ' + all.length + ' 个候选，但当前筛选条件下没有匹配' +
          (hiddenByMask ? '（其中 ' + hiddenByMask + ' 个仅因 mask 规则被隐藏）' : '') + '。', 'warn');
      } else {
        setStatus('已找到 ' + all.length + ' 个候选，但搜索仍在继续穷举后续阶段；请先调整筛选确认，确认后可先采用/下载再取消，否则继续等待。', 'warn');
      }
    } else if (idxs.length === 0) {
      setStatus(hiddenByMask
        ? '有 ' + hiddenByMask + ' 个候选仅因 mask 规则被隐藏；原图可能使用了非最优/强制 mask。关闭该规则即可查看。'
        : '成功，但当前筛选条件下没有候选。请调整筛选文本或取消“只看 mask 相同”。', 'warn');
    } else {
      const unknownNote = lastResult.totalUnknownErrors
        ? '，另自动纠正 ' + lastResult.totalUnknownErrors + ' 个未标注的未知码字'
        : '';
      setStatus('搜索已穷举完所有阶段：共 ' + all.length + ' 个通过校验的候选，当前显示 ' + idxs.length + ' 个' + unknownNote + '。', all.length > 1 ? 'warn' : 'ok');
    }
  }

  function renderResult(r, ms) {
    const out = $('out');
    const lines = [];
    if (r.ok) {
      r._ms = ms;
      lastResult = r;
      selectedSolutionIndex = -1;
      renderCandidateList();
      return;
    }
    lines.push('❌ 未修复');
      lines.push('原因: ' + (r.message || '未知'));
      if (r.result && r.result.freeCounts) lines.push('自由码字数: [' + r.result.freeCounts.join(', ') + ']');
      if (r.rawFreeCounts) lines.push('未加填充约束时自由码字数: [' + r.rawFreeCounts.join(', ') + '] → ' + fmtPow(r.rawTotalFree) + ' 种');
      lines.push('版本 ' + r.version + ' · 纠错 ' + LEVELS[r.ecl] + ' · mask ' + r.mask);
      if (r.searchStageLabel) lines.push('最后阶段: 阶段 ' + r.searchStage + ' · ' + r.searchStageLabel);
      lines.push('');
      lines.push('可能原因:');
      lines.push('  · 标记范围还不够，未标注的损坏码字超过了该块的错误纠错能力；');
      lines.push('  · 标记范围太大，把完好的码字也擦掉了（自由码字爆炸）；');
      lines.push('  · 某个格子的黑白点被手工改错了；');
      lines.push('  · 损坏超过该版本纠错等级的极限。');
      out.textContent = lines.join('\n');
      setStatus('没有找到通过校验的候选。请根据上面的原因调整标记再试。', 'err');
      clearPreview();
      clearCandidateSelect();
  }

  function decodeNow() {
    if (!geom || !grid || !damage) return;
    cancelWorker(false);
    resetProgress();

    const infer = $('inferPadding').checked;
    decodeStartedAt = performance.now();
    const sourceEl = $('qr-worker-source');
    if (!sourceEl) {
      setStatus('缺少后台 Worker 代码，无法启动搜索。', 'err');
      return;
    }

    let w;
    let url;
    try {
      const blob = new Blob([sourceEl.textContent], { type: 'application/javascript' });
      url = URL.createObjectURL(blob);
      w = new Worker(url);
    } catch (e) {
      if (url) URL.revokeObjectURL(url);
      setStatus('无法创建后台 Worker: ' + e.message, 'err');
      return;
    }

    worker = w;
    workerUrl = url;
    const requestId = ++workerSeq;
    activeRequestId = requestId;
    setRunning(true);
    setStatus('已提交后台搜索；搜索进行中，二维码标注已锁定，取消或完成后再修改。阶段进度和预估时间会显示在这里。', '');
    $('progressStage').textContent = '阶段：准备中';
    $('progressMeta').textContent = '正在启动后台 Worker...';
    $('estimate').textContent = '预估计算量（最坏情况）：正在估算...';

    w.onmessage = function (ev) {
      if (worker !== w || ev.data.id !== requestId) return;
      const msg = ev.data;
      if (msg.type === 'estimate') {
        handleEstimate(msg.estimate);
        return;
      }
      if (msg.type === 'progress') {
        handleProgress(msg.progress);
        return;
      }
      if (msg.type === 'candidate') {
        const incoming = msg.solution;
        let existing = -1;
        for (let i = 0; i < streamSolutions.length; i++) {
          if (streamSolutions[i].text === incoming.text) {
            existing = i;
            break;
          }
        }
        streamMeta = msg.meta;
        if (existing >= 0) {
          // Same scan result: keep one entry, but prefer the mask-matching
          // variant if a later stage produced one.
          if (!streamSolutions[existing].maskMatch && incoming.maskMatch) {
            streamSolutions[existing] = incoming;
            streaming = true;
            scheduleStreamFlush();
          }
          return;
        }
        const first = streamSolutions.length === 0;
        streaming = true;
        streamSolutions.push(incoming);
        if (first) flushStream();
        else scheduleStreamFlush();
        return;
      }
      if (msg.type === 'result') {
        const r = msg.result;
        cancelWorker(false);
        activeRequestId = 0;
        resetStreamState();
        $('progressPercent').textContent = '100%';
        $('progressFill').style.width = '100%';
        $('progressStage').textContent = r.ok ? '阶段：完成' : '阶段：结束';
        $('progressMeta').textContent = '总耗时 ' + fmtDuration(r._ms || 0) +
          (r.ok && r.searchStageLabel ? ' · ' + r.searchStageLabel : '');
        lastResult = r;
        renderResult(r, r._ms || 0);
        return;
      }
      if (msg.type === 'error') {
        cancelWorker(false);
        markStreamStopped();
        setStatus('后台搜索异常: ' + msg.message, 'err');
        appendProgressLine('后台搜索异常: ' + msg.message);
      }
    };

    w.onerror = function (ev) {
      if (worker !== w) return;
      cancelWorker(false);
      markStreamStopped();
      const message = ev && ev.message ? ev.message : 'Worker 运行失败';
      setStatus('后台搜索异常: ' + message, 'err');
      appendProgressLine('后台搜索异常: ' + message);
    };

    w.postMessage({
      type: 'decode',
      id: requestId,
      grid: grid.slice(),
      damage: damage.slice(),
      N: geom.N,
      opts: {
        inferPadding: infer,
        bruteForceFormat: $('bruteForceFormat').checked,
        forceFormatBrute: $('forceFormatBrute').checked,
        exhaustive: true
      }
    });
  }

  function downloadPng() {
    if (!geom) return;
    const src = currentPreviewGrid || ((lastResult && lastResult.ok) ? lastResult.repairedGrid : grid);
    const N = geom.N, scale = 12, quiet = 4;
    const size = (N + 2 * quiet) * scale;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, size, size);
    x.fillStyle = '#000';
    for (let r = 0; r < N; r++) for (let col = 0; col < N; col++) {
      if (src[r * N + col]) x.fillRect((col + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = 'qr-repaired.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ---------- events ----------
  $('btnAutoGrid').addEventListener('click', function () {
    if (!img) return;
    detectGeometry(); sampleGrid();
    damage = new Uint8Array(geom.N * geom.N);
    invalidateResult();
    draw(); updateInfo();
    setStatus('已重新用 Finder 图案定位网格，并重置损坏标记。', '');
  });
  $('btnAutoBits').addEventListener('click', function () {
    if (!geom) return;
    sampleGrid();
    invalidateResult();
    draw(); updateInfo();
    setStatus('已按当前网格和阈值重新采样黑白点。', '');
  });
  $('btnAutoDamage').addEventListener('click', function () {
    if (!geom) return;
    autoMarkDamage();
  });
  $('btnClearDamage').addEventListener('click', function () {
    if (!damage) return;
    damage.fill(0);
    invalidateResult();
    draw(); updateInfo();
    setStatus('已清除所有损坏标记。', '');
  });
  $('btnReset').addEventListener('click', function () {
    if (!img) return;
    threshold = 80; $('thr').value = '80'; $('thrVal').textContent = '80';
    zoom = 1; updateZoomLabel();
    document.querySelector('input[name=mode][value=toggle]').checked = true;
    mode = 'toggle';
    sampleGrid();
    damage = new Uint8Array(geom.N * geom.N);
    invalidateResult();
    draw(); updateInfo();
    setStatus('已重置阈值、缩放和损坏标记。', '');
  });
  $('btnDecode').addEventListener('click', decodeNow);
  $('btnCancel').addEventListener('click', function () { cancelWorker(true); });
  $('btnAdopt').addEventListener('click', function () {
    if (!currentPreviewGrid) return;
    grid = Uint8Array.from(currentPreviewGrid);
    damage = new Uint8Array(geom.N * geom.N);
    draw(); updateInfo();
    setStatus('已把当前预览（含定位/校正图案和生成器选定的掩码）写回主网格。', 'ok');
  });
  $('btnDownload').addEventListener('click', downloadPng);
  $('filterText').addEventListener('input', function () {
    if (lastResult && lastResult.ok) renderCandidateList();
  });
  $('filterMask').addEventListener('change', function () {
    if (lastResult && lastResult.ok) renderCandidateList();
  });
  ['filterPrintable', 'filterAscii', 'filterUrl'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      if (lastResult && lastResult.ok) renderCandidateList();
    });
  });
  $('candidateSelect').addEventListener('change', function () {
    const v = parseInt(this.value, 10);
    if (isNaN(v)) return;
    selectedSolutionIndex = v;
    updatePreviewForSelected();
  });
  $('previewOriginalMask').addEventListener('change', function () {
    if (lastResult && lastResult.ok) updatePreviewForSelected();
  });

  $('fileInput').addEventListener('change', function (e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    loadFile(f);
    e.target.value = '';
  });

  document.addEventListener('dragenter', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    if (runningSearch) return;
    dragDepth++;
    $('canvasWrap').classList.add('drop-active');
  });
  document.addEventListener('dragover', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', function (e) {
    if (!dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth || !e.relatedTarget) clearDropHighlight();
  });
  document.addEventListener('drop', function (e) {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    clearDropHighlight();
    if (runningSearch) {
      setStatus('搜索进行中，先取消或等待完成后再换图。', 'warn');
      return;
    }
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) {
      for (let i = 0; i < files.length; i++) {
        if (isImageFile(files[i])) {
          loadFile(files[i]);
          return;
        }
      }
    }
    setStatus('没有检测到图片文件（PNG / JPG / WebP / SVG）。', 'err');
  });

  $('thr').addEventListener('input', function () {
    threshold = parseInt(this.value, 10);
    $('thrVal').textContent = threshold;
    if (geom) { sampleGrid(); invalidateResult(); draw(); updateInfo(); }
  });

  document.querySelectorAll('input[name=mode]').forEach(function (el) {
    el.addEventListener('change', function () { mode = el.value; });
  });
  $('zoomIn').addEventListener('click', function () { zoom = Math.min(3, Math.round((zoom + 0.25) * 100) / 100); updateZoomLabel(); draw(); });
  $('zoomOut').addEventListener('click', function () { zoom = Math.max(0.1, Math.round((zoom - 0.25) * 100) / 100); updateZoomLabel(); draw(); });
  function updateZoomLabel() { $('zoomLabel').textContent = Math.round(zoom * 100) + '%'; }
  function fitImageToView() {
    if (!img || !geom) return;
    const wrap = $('canvasWrap');
    const availW = Math.max(200, wrap.clientWidth - 2);
    const availH = Math.max(200, (window.innerHeight || 800) * 0.68);
    const fit = Math.min(availW / imgW, availH / imgH);
    zoom = Math.max(0.05, Math.min(1, fit));
    updateZoomLabel();
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (runningSearch) { e.preventDefault(); return; }
    if (e.button !== 0) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    dragMode = mode;
    dragging = true;
    lastCell = idxOf(cell);
    if (dragMode === 'rect') {
      rectStart = { r: cell.r, c: cell.c };
      rectEnd = { r: cell.r, c: cell.c };
    } else if (dragMode === 'toggle') {
      paintValue = grid[lastCell] ? 0 : 1;
      grid[lastCell] = paintValue;
    } else {
      paintValue = damage[lastCell] ? 0 : 1;
      damage[lastCell] = paintValue;
    }
    if (dragMode !== 'rect') {
      invalidateResult();
      updateInfo();
    }
    if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) {} }
    scheduleDraw();
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (runningSearch) return;
    const cell = cellFromEvent(e);
    hover = cell;
    if (dragging && cell) {
      if (dragMode === 'rect') {
        rectEnd = { r: cell.r, c: cell.c };
      } else {
        const idx = idxOf(cell);
        if (idx !== lastCell) {
          if (dragMode === 'toggle') grid[idx] = paintValue;
          else damage[idx] = paintValue;
          lastCell = idx;
          invalidateResult();
          updateInfo();
        }
      }
    }
    scheduleDraw();
  });
  function endDrag(e, commit) {
    if (!dragging) return;
    let changed = false;
    if (dragMode === 'rect' && rectStart && rectEnd) {
      if (commit) changed = markDamageRect(rectStart, rectEnd);
      rectStart = null;
      rectEnd = null;
      if (changed) {
        invalidateResult();
        updateInfo();
      }
    }
    dragging = false;
    lastCell = -1;
    if (canvas.releasePointerCapture) { try { canvas.releasePointerCapture(e.pointerId); } catch (err) {} }
    scheduleDraw();
  }
  canvas.addEventListener('pointerup', function (e) { endDrag(e, true); });
  canvas.addEventListener('pointercancel', function (e) { endDrag(e, false); });
  canvas.addEventListener('pointerleave', function () { hover = null; scheduleDraw(); });
  canvas.addEventListener('contextmenu', function (e) {
    if (runningSearch) { e.preventDefault(); return; }
    const cell = cellFromEvent(e);
    if (cell && damage) {
      damage[idxOf(cell)] = 0;
      invalidateResult();
      scheduleDraw();
      updateInfo();
    }
    e.preventDefault();
  });

  // init: no embedded sample; wait for a user-selected file
  clearPreview();
  clearCandidateSelect();
  resetProgress();
  setImageReady(false);
  setStatus('请选择一张二维码图片。', '');
})();
