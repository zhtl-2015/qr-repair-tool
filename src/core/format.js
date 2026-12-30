'use strict';

const { eclIndexFromBits } = require('./spec.js');

function bchFormat(data5) {
  const g = 0x537;
  let v = data5 << 10;
  for (let i = 14; i >= 10; i--) if ((v >> i) & 1) v ^= g << (i - 10);
  return (data5 << 10) | v;
}

function formatCoords(N) {
  const coords1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const coords2 = [];
  for (let i = 0; i < 7; i++) coords2.push([N - 1 - i, 8]);
  for (let i = 0; i < 8; i++) coords2.push([8, N - 8 + i]);
  return { coords1, coords2 };
}

function readFormat(grid, N) {
  const { coords1, coords2 } = formatCoords(N);

  function read(coords) {
    let v = 0;
    for (const [r, c] of coords) v = (v << 1) | (grid[r * N + c] ? 1 : 0);
    return v;
  }

  function nearest(raw) {
    let bestData = -1;
    let bestDist = 99;
    for (let d = 0; d < 32; d++) {
      const cand = bchFormat(d) ^ 0x5412;
      const dist = popcount(cand ^ raw);
      if (dist < bestDist) {
        bestDist = dist;
        bestData = d;
      }
    }
    return { data: bestData, dist: bestDist };
  }

  const raw1 = read(coords1);
  const raw2 = read(coords2);
  const n1 = nearest(raw1);
  const n2 = nearest(raw2);

  let data;
  let dist;
  if (n1.data === n2.data) {
    data = n1.data;
    dist = Math.min(n1.dist, n2.dist);
  } else if (n1.dist < n2.dist) {
    data = n1.data;
    dist = n1.dist;
  } else if (n2.dist < n1.dist) {
    data = n2.data;
    dist = n2.dist;
  } else {
    return {
      ok: false,
      reason: '格式位两份矛盾',
      raw1,
      raw2,
      data1: n1.data,
      data2: n2.data,
      dist1: n1.dist,
      dist2: n2.dist
    };
  }

  if (dist > 3) {
    return {
      ok: false,
      reason: '格式位错误过多',
      dist,
      raw1,
      raw2,
      data1: n1.data,
      data2: n2.data,
      dist1: n1.dist,
      dist2: n2.dist
    };
  }
  const eclBits = (data >> 3) & 3;
  const mask = data & 7;
  return {
    ok: true,
    data,
    dist,
    ecl: eclIndexFromBits(eclBits),
    mask,
    eclBits,
    raw1,
    raw2,
    data1: n1.data,
    data2: n2.data
  };
}

function popcount(x) {
  let c = 0;
  while (x) { x &= x - 1; c++; }
  return c;
}

function writeFormat(g, N, eclBits, mask) {
  const data5 = ((eclBits & 3) << 3) | (mask & 7);
  const fmt = bchFormat(data5) ^ 0x5412;
  const { coords1, coords2 } = formatCoords(N);
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    const a = coords1[i];
    const b = coords2[i];
    g[a[0] * N + a[1]] = bit;
    g[b[0] * N + b[1]] = bit;
  }
}

function versionInfoBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
  return (version << 12) | (rem & 0xFFF);
}

function writeVersionInfo(g, version, N) {
  const bits = versionInfoBits(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    const a = N - 11 + (i % 3);
    const b = Math.floor(i / 3);
    g[b * N + a] = bit;
    g[a * N + b] = bit;
  }
}

module.exports = {
  bchFormat,
  formatCoords,
  readFormat,
  writeFormat,
  versionInfoBits,
  writeVersionInfo
};
