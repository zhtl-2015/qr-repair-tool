#!/usr/bin/env node
'use strict';

/**
 * Generate a QR test pattern (PNG or SVG) plus a JSON sidecar.
 *
 * Example:
 *   node tools/generate-qr.js --text "hello" --version 5 --ecl H \
 *     --damage 12,12,24,24 --output tests/fixtures/v5-h-damaged.png
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { encode } = require('./qr-encoder.js');
const { formatCoords, bchFormat } = require('../src/core/format.js');

function usage() {
  console.log([
    '用法: node tools/generate-qr.js [选项]',
    '',
    '  --text, -t <文本>             二维码内容（默认 QR repair test）',
    '  --version, -v <1-40>         版本；省略则自动选择最小版本',
    '  --ecl, -e <L|M|Q|H>          纠错等级（默认 M）',
    '  --mask, -m <0-7|auto>        掩码（默认 auto）',
    '  --scale <整数>               每个模块的像素数（默认 12）',
    '  --border <整数>              静区宽度，单位模块（默认 4）',
    '  --damage <r0,c0,r1,c1>       已知损坏矩形，可重复；写入 knownDamage',
    '  --damage-rect <r0,c0,r1,c1>  同上，显式矩形',
    '  --damage-circle <cx,cy,r>    已知损坏圆形，可重复',
    '  --damage-ellipse <cx,cy,rx,ry> 已知损坏椭圆，可重复',
    '  --damage-diamond <cx,cy,r>   已知损坏菱形（曼哈顿距离），可重复',
    '  --unknown <r0,c0,r1,c1>      未标注损坏矩形，可重复；只写入 unknownDamage',
    '  --unknown-rect <r0,c0,r1,c1> 同上，显式矩形',
    '  --unknown-circle <cx,cy,r>   未标注损坏圆形，可重复',
    '  --unknown-ellipse <cx,cy,rx,ry> 未标注损坏椭圆，可重复',
    '  --unknown-diamond <cx,cy,r>  未标注损坏菱形，可重复',
    '  --damage-value <white|black|gray> 损坏显示方式（默认 white；gray 适合手动标红）',
    '  --corrupt-format             把第二份 format bits 改成另一组合法格式（测试 format 穷举）',
    '  --output, -o <路径>          输出 .png 或 .svg（默认 tests/fixtures/qr-test.png）',
    '  --metadata <路径>            元数据 JSON（默认与输出同名的 .json）',
    '  --no-metadata                不写 JSON'
  ].join('\n'));
}

function parseRect(value) {
  const parts = String(value).split(',').map(function (x) { return Number(x.trim()); });
  if (parts.length !== 4 || parts.some(function (x) { return !Number.isInteger(x); })) {
    throw new Error('矩形格式应为 r0,c0,r1,c1: ' + value);
  }
  const r0 = Math.min(parts[0], parts[2]);
  const r1 = Math.max(parts[0], parts[2]);
  const c0 = Math.min(parts[1], parts[3]);
  const c1 = Math.max(parts[1], parts[3]);
  return { r0, c0, r1, c1 };
}

function parseIntegers(value, count, label) {
  const parts = String(value).split(',').map(function (x) { return Number(x.trim()); });
  if (parts.length !== count || parts.some(function (x) { return !Number.isInteger(x); })) {
    throw new Error(label + ' 需要 ' + count + ' 个整数: ' + value);
  }
  return parts;
}

function parseCircle(value) {
  const p = parseIntegers(value, 3, '圆形 cx,cy,r');
  return { type: 'circle', cx: p[0], cy: p[1], r: Math.max(0, p[2]) };
}

function parseEllipse(value) {
  const p = parseIntegers(value, 4, '椭圆 cx,cy,rx,ry');
  return { type: 'ellipse', cx: p[0], cy: p[1], rx: Math.max(0, p[2]), ry: Math.max(0, p[3]) };
}

function parseDiamond(value) {
  const p = parseIntegers(value, 3, '菱形 cx,cy,r');
  return { type: 'diamond', cx: p[0], cy: p[1], r: Math.max(0, p[2]) };
}

function parseArgs(argv) {
  const opts = {
    text: 'QR repair test',
    ecl: 'M',
    mask: 'auto',
    scale: 12,
    border: 4,
    output: 'tests/fixtures/qr-test.png',
    damage: [],
    unknown: [],
    damageValue: 'white',
    corruptFormat: false,
    metadata: null,
    noMetadata: false
  };

  function need(i, flag) {
    if (i + 1 >= argv.length) throw new Error(flag + ' 缺少参数');
    return argv[i + 1];
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      opts.help = true;
    } else if (a === '--text' || a === '-t') {
      opts.text = need(i, a);
      i++;
    } else if (a === '--version' || a === '-v') {
      opts.version = Number(need(i, a));
      i++;
    } else if (a === '--ecl' || a === '-e') {
      opts.ecl = need(i, a);
      i++;
    } else if (a === '--mask' || a === '-m') {
      const v = need(i, a);
      opts.mask = v === 'auto' ? 'auto' : Number(v);
      i++;
    } else if (a === '--scale') {
      opts.scale = Number(need(i, a));
      i++;
    } else if (a === '--border') {
      opts.border = Number(need(i, a));
      i++;
    } else if (a === '--damage' || a === '--damage-rect') {
      opts.damage.push(parseRect(need(i, a)));
      i++;
    } else if (a === '--damage-circle') {
      opts.damage.push(parseCircle(need(i, a)));
      i++;
    } else if (a === '--damage-ellipse') {
      opts.damage.push(parseEllipse(need(i, a)));
      i++;
    } else if (a === '--damage-diamond') {
      opts.damage.push(parseDiamond(need(i, a)));
      i++;
    } else if (a === '--unknown' || a === '--unknown-rect') {
      opts.unknown.push(parseRect(need(i, a)));
      i++;
    } else if (a === '--unknown-circle') {
      opts.unknown.push(parseCircle(need(i, a)));
      i++;
    } else if (a === '--unknown-ellipse') {
      opts.unknown.push(parseEllipse(need(i, a)));
      i++;
    } else if (a === '--unknown-diamond') {
      opts.unknown.push(parseDiamond(need(i, a)));
      i++;
    } else if (a === '--damage-value') {
      opts.damageValue = need(i, a);
      i++;
    } else if (a === '--corrupt-format') {
      opts.corruptFormat = true;
    } else if (a === '--output' || a === '-o') {
      opts.output = need(i, a);
      i++;
    } else if (a === '--metadata') {
      opts.metadata = need(i, a);
      i++;
    } else if (a === '--no-metadata') {
      opts.noMetadata = true;
    } else {
      throw new Error('未知参数: ' + a);
    }
  }
  return opts;
}

function shapeBounds(shape) {
  if (shape.type === 'rect') {
    return { r0: shape.r0, c0: shape.c0, r1: shape.r1, c1: shape.c1 };
  }
  if (shape.type === 'circle') {
    return { r0: shape.cx - shape.r, c0: shape.cy - shape.r, r1: shape.cx + shape.r, c1: shape.cy + shape.r };
  }
  if (shape.type === 'ellipse') {
    return { r0: shape.cx - shape.rx, c0: shape.cy - shape.ry, r1: shape.cx + shape.rx, c1: shape.cy + shape.ry };
  }
  if (shape.type === 'diamond') {
    return { r0: shape.cx - shape.r, c0: shape.cy - shape.r, r1: shape.cx + shape.r, c1: shape.cy + shape.r };
  }
  throw new Error('未知损坏形状: ' + shape.type);
}

function shapeContains(shape, r, c) {
  if (shape.type === 'rect') {
    return r >= shape.r0 && r <= shape.r1 && c >= shape.c0 && c <= shape.c1;
  }
  if (shape.type === 'circle') {
    const dr = r - shape.cx;
    const dc = c - shape.cy;
    return dr * dr + dc * dc <= shape.r * shape.r;
  }
  if (shape.type === 'ellipse') {
    const dr = (r - shape.cx) / Math.max(1, shape.rx);
    const dc = (c - shape.cy) / Math.max(1, shape.ry);
    return dr * dr + dc * dc <= 1;
  }
  if (shape.type === 'diamond') {
    return Math.abs(r - shape.cx) + Math.abs(c - shape.cy) <= shape.r;
  }
  return false;
}

function applyDamage(grid, N, knownShapes, unknownShapes, value) {
  const known = [];
  const unknown = [];
  const overlay = new Uint8Array(N * N);
  const knownSet = new Set();
  const unknownSet = new Set();

  function visit(shapes, list, set) {
    for (const shape of shapes) {
      const b = shapeBounds(shape);
      for (let r = Math.max(0, b.r0); r <= Math.min(N - 1, b.r1); r++) {
        for (let c = Math.max(0, b.c0); c <= Math.min(N - 1, b.c1); c++) {
          if (!shapeContains(shape, r, c)) continue;
          const idx = r * N + c;
          // Gray is a visual/manual-marking aid. The sampled luminance of a
          // gray module is "dark", so metadata records 1 to match sampling.
          grid[idx] = value === 'gray' ? 1 : (value === 'black' ? 1 : 0);
          if (value === 'gray') overlay[idx] = 1;
          if (!set.has(idx)) {
            set.add(idx);
            list.push([r, c]);
          }
        }
      }
    }
  }

  visit(knownShapes, known, knownSet);
  visit(unknownShapes, unknown, unknownSet);
  return { known, unknown, overlay };
}

function corruptSecondFormatCopy(grid, N, eclBits, mask) {
  const actual = ((eclBits & 3) << 3) | (mask & 7);
  const other = actual ^ 1; // same ECL, different mask
  const fmt = bchFormat(other) ^ 0x5412;
  const coords2 = formatCoords(N).coords2;
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    const [r, c] = coords2[i];
    grid[r * N + c] = bit;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(grid, N, scale, border, overlay) {
  const modules = N + 2 * border;
  const width = modules * scale;
  const height = modules * scale;
  const stride = width + 1;
  const raw = Buffer.alloc(stride * height, 255);

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0
    const mr = Math.floor(y / scale) - border;
    if (mr < 0 || mr >= N) continue;
    for (let x = 0; x < width; x++) {
      const mc = Math.floor(x / scale) - border;
      if (mc < 0 || mc >= N) continue;
      const idx = mr * N + mc;
      if (overlay && overlay[idx]) raw[rowStart + 1 + x] = 128;
      else if (grid[idx]) raw[rowStart + 1 + x] = 0;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function renderSvg(grid, N, scale, border, overlay) {
  const mods = N + 2 * border;
  const size = mods * scale;
  const parts = [];
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">');
  parts.push('<rect width="100%" height="100%" fill="#fff"/>');
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const idx = r * N + c;
      let fill = null;
      if (overlay && overlay[idx]) fill = '#808080';
      else if (grid[idx]) fill = '#000';
      if (!fill) continue;
      parts.push('<rect x="' + ((c + border) * scale) + '" y="' + ((r + border) * scale) + '" width="' + scale + '" height="' + scale + '" fill="' + fill + '"/>');
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }
  if (opts.damageValue !== 'white' && opts.damageValue !== 'black' && opts.damageValue !== 'gray') {
    throw new Error('--damage-value 只能是 white、black 或 gray');
  }
  if (!Number.isInteger(opts.scale) || opts.scale < 1) throw new Error('--scale 必须是正整数');
  if (!Number.isInteger(opts.border) || opts.border < 0) throw new Error('--border 必须是非负整数');

  const qr = encode(opts.text, {
    version: opts.version,
    ecl: opts.ecl,
    mask: opts.mask
  });
  const N = qr.size;
  const grid = Array.from(qr.grid);
  if (opts.corruptFormat) corruptSecondFormatCopy(grid, N, qr.eclBits, qr.mask);
  const damage = applyDamage(grid, N, opts.damage, opts.unknown, opts.damageValue);

  const output = path.resolve(opts.output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const ext = path.extname(output).toLowerCase();
  if (ext === '.svg') {
    fs.writeFileSync(output, renderSvg(grid, N, opts.scale, opts.border, damage.overlay), 'utf8');
  } else {
    fs.writeFileSync(output, encodePng(grid, N, opts.scale, opts.border, damage.overlay));
  }

  if (!opts.noMetadata) {
    const metadataPath = opts.metadata
      ? path.resolve(opts.metadata)
      : output.replace(/\.[^.]+$/, '') + '.json';
    const modules = [];
    for (let r = 0; r < N; r++) {
      modules.push(Array.from(grid.slice(r * N, (r + 1) * N)).join(''));
    }
    const metadata = {
      text: qr.text,
      version: qr.version,
      ecl: qr.ecl,
      eclIndex: qr.eclIndex,
      eclBits: qr.eclBits,
      mask: qr.mask,
      maskAuto: opts.mask === 'auto',
      damageValue: opts.damageValue,
      formatBitsCorrupted: !!opts.corruptFormat,
      size: N,
      modules,
      knownDamage: damage.known,
      unknownDamage: damage.unknown
    };
    fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + '\n', 'utf8');
    console.log('metadata:', metadataPath);
  }

  console.log(
    'generated:', output,
    '| version', qr.version, '| ecl', qr.ecl, '| mask', qr.mask,
    '| knownDamage', damage.known.length, '| unknownDamage', damage.unknown.length
  );
}

try {
  main();
} catch (err) {
  console.error('生成失败:', err.message);
  process.exitCode = 1;
}
