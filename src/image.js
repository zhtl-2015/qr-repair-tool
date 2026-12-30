'use strict';

/**
 * Pure image-processing helpers used by the browser UI. Keeping these free
 * of DOM code makes the grid finder and sampler testable in Node.
 */

function detectGeometry(lum, w, h, darkThreshold) {
  const threshold = darkThreshold === undefined ? 180 : darkThreshold;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      if (lum[off + x] < threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error('找不到深色二维码区域');

  let best = null;
  for (let v = 1; v <= 40; v++) {
    const N = 17 + 4 * v;
    const sx = (maxX - minX + 1) / N;
    const sy = (maxY - minY + 1) / N;
    let score = 0;
    let total = 0;
    const corners = [[0, 0], [0, N - 7], [N - 7, 0]];
    for (const [br, bc] of corners) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const cx = Math.floor(minX + (bc + c + 0.5) * sx);
          const cy = Math.floor(minY + (br + r + 0.5) * sy);
          const dark = (cx >= 0 && cx < w && cy >= 0 && cy < h && lum[cy * w + cx] < threshold) ? 1 : 0;
          const expected = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
          if (dark === expected) score++;
          total++;
        }
      }
    }
    const ratio = score / total;

    // A finder-only score can tie between neighbouring versions (for example
    // v9/v10/v11 all score 1.0 on a v10 symbol). The timing pattern resolves
    // that tie because it must alternate all the way across the symbol.
    let timingMatched = 0;
    let timingTotal = 0;
    for (let i = 8; i < N - 8; i++) {
      const expected = (i % 2 === 0) ? 1 : 0;
      const rowX = Math.floor(minX + (i + 0.5) * sx);
      const rowY = Math.floor(minY + (6 + 0.5) * sy);
      if (rowX >= 0 && rowX < w && rowY >= 0 && rowY < h) {
        if ((lum[rowY * w + rowX] < threshold ? 1 : 0) === expected) timingMatched++;
        timingTotal++;
      }
      const colX = Math.floor(minX + (6 + 0.5) * sx);
      const colY = Math.floor(minY + (i + 0.5) * sy);
      if (colX >= 0 && colX < w && colY >= 0 && colY < h) {
        if ((lum[colY * w + colX] < threshold ? 1 : 0) === expected) timingMatched++;
        timingTotal++;
      }
    }
    const timing = timingTotal ? timingMatched / timingTotal : 0;
    const combined = ratio * 0.85 + timing * 0.15;
    if (!best || combined > best.combined) {
      best = { N, ratio, timing, combined, sx, sy };
    }
  }
  return {
    x0: minX,
    y0: minY,
    sx: best.sx,
    sy: best.sy,
    N: best.N,
    ratio: best.ratio,
    timing: best.timing,
    score: best.combined
  };
}

function sampleGrid(lum, w, h, geom, threshold) {
  const N = geom.N;
  const x0 = geom.x0;
  const y0 = geom.y0;
  const sx = geom.sx;
  const sy = geom.sy;
  const g = new Uint8Array(N * N);
  const d = new Float32Array(N * N);
  const hw = Math.max(2, Math.round(sx * 0.25));
  const hh = Math.max(2, Math.round(sy * 0.25));

  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cx = x0 + (c + 0.5) * sx;
      const cy = y0 + (r + 0.5) * sy;
      const left = Math.max(0, Math.floor(cx - hw));
      const right = Math.min(w - 1, Math.floor(cx + hw));
      const top = Math.max(0, Math.floor(cy - hh));
      const bottom = Math.min(h - 1, Math.floor(cy + hh));
      let sum = 0;
      let cnt = 0;
      for (let yy = top; yy <= bottom; yy++) {
        const off = yy * w;
        for (let xx = left; xx <= right; xx++) {
          sum += lum[off + xx];
          cnt++;
        }
      }
      const dark = 255 - (cnt ? sum / cnt : 255);
      d[r * N + c] = dark;
      g[r * N + c] = dark > threshold ? 1 : 0;
    }
  }
  return { grid: g, darkness: d };
}

function autoMarkDamage(darkness, N, threshold) {
  const cand = new Uint8Array(N * N);
  for (let i = 0; i < cand.length; i++) cand[i] = darkness[i] < threshold ? 1 : 0;

  // Erode 3x3, keep connected components of at least three cells, then dilate
  // back. This is deliberately conservative about isolated white modules.
  const ero = new Uint8Array(N * N);
  for (let r = 1; r < N - 1; r++) {
    for (let c = 1; c < N - 1; c++) {
      let ok = true;
      for (let dr = -1; dr <= 1 && ok; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!cand[(r + dr) * N + (c + dc)]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) ero[r * N + c] = 1;
    }
  }

  const label = new Int32Array(N * N).fill(-1);
  const comps = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const idx = r * N + c;
      if (!ero[idx] || label[idx] >= 0) continue;
      const id = comps.length;
      const cells = [];
      const stack = [idx];
      label[idx] = id;
      while (stack.length) {
        const p = stack.pop();
        cells.push(p);
        const pr = Math.floor(p / N);
        const pc = p % N;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue;
            const nr = pr + dr;
            const nc = pc + dc;
            if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
            const np = nr * N + nc;
            if (ero[np] && label[np] < 0) {
              label[np] = id;
              stack.push(np);
            }
          }
        }
      }
      comps.push(cells);
    }
  }

  const sel = new Uint8Array(N * N);
  for (const cells of comps) {
    if (cells.length >= 3) for (const p of cells) sel[p] = 1;
  }

  const damage = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!sel[r * N + c]) continue;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < N && nc >= 0 && nc < N) damage[nr * N + nc] = 1;
        }
      }
    }
  }
  return damage;
}

module.exports = { detectGeometry, sampleGrid, autoMarkDamage };
