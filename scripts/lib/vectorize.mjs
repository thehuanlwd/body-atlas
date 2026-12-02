// 矢量化核心（零依赖）。
// 任务 1.1：纯 JS inflate + PNG 解码 + 按色值容差生成二值图。
// 任务 1.2：去噪、填孔、marching squares 轮廓追踪（第 4 节）。
// 任务 1.3：折线简化（RDP）、闭合三次贝塞尔拟合、归一化到 viewBox 0 0 560 920、掩膜到 SVG path/字符串（第 5 节）。

// ---------------------------------------------------------------------------
// 1. 纯 JS inflate（RFC 1951 / RFC 1950）
// ---------------------------------------------------------------------------

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** 由码长数组构建规范 Huffman 解码表。 */
function buildHuffman(lengths) {
  const count = new Uint16Array(16);
  for (const l of lengths) count[l]++;
  count[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]) symbols[offs[lengths[i]]++] = i;
  }
  return { count, symbols };
}

let fixedTables = null;
function getFixedTables() {
  if (!fixedTables) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144);
    l.fill(9, 144, 256);
    l.fill(7, 256, 280);
    l.fill(8, 280, 288);
    fixedTables = { lit: buildHuffman(l), dist: buildHuffman(new Uint8Array(30).fill(5)) };
  }
  return fixedTables;
}

/**
 * 解压裸 DEFLATE 数据流。
 * @param {Uint8Array} src
 * @param {number} [start=0] 起始偏移
 * @returns {Uint8Array}
 */
export function inflateRaw(src, start = 0) {
  let pos = start;
  let bitBuf = 0;
  let bitCnt = 0;
  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let outPos = 0;

  const ensure = (n) => {
    if (outPos + n <= out.length) return;
    let size = out.length * 2;
    while (size < outPos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(out.subarray(0, outPos));
    out = next;
  };
  const bits = (n) => {
    while (bitCnt < n) {
      if (pos >= src.length) throw new Error('inflate: unexpected end of data');
      bitBuf |= src[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  };
  const decodeSym = (h) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbols[index + (code - first)];
      index += c;
      first += c;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('inflate: invalid Huffman code');
  };

  const inflateBlock = (lit, dist) => {
    for (;;) {
      let sym = decodeSym(lit);
      if (sym < 256) {
        ensure(1);
        out[outPos++] = sym;
      } else if (sym === 256) {
        return;
      } else {
        sym -= 257;
        if (sym >= 29) throw new Error('inflate: invalid length symbol');
        const len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
        const ds = decodeSym(dist);
        if (ds >= 30) throw new Error('inflate: invalid distance symbol');
        const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
        if (d > outPos) throw new Error('inflate: distance too far back');
        ensure(len);
        for (let i = 0; i < len; i++) {
          out[outPos] = out[outPos - d];
          outPos++;
        }
      }
    }
  };

  let final = 0;
  while (!final) {
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0; // 丢弃当前字节剩余位
      if (pos + 4 > src.length) throw new Error('inflate: unexpected end of data');
      const len = src[pos] | (src[pos + 1] << 8);
      const nlen = src[pos + 2] | (src[pos + 3] << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('inflate: stored block length mismatch');
      pos += 4;
      if (pos + len > src.length) throw new Error('inflate: unexpected end of data');
      ensure(len);
      out.set(src.subarray(pos, pos + len), outPos);
      outPos += len;
      pos += len;
    } else if (type === 1) {
      const t = getFixedTables();
      inflateBlock(t.lit, t.dist);
    } else if (type === 2) {
      const hlit = bits(5) + 257;
      const hdist = bits(5) + 1;
      const hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
      const clH = buildHuffman(cl);
      const lengths = new Uint8Array(hlit + hdist);
      let i = 0;
      while (i < hlit + hdist) {
        const sym = decodeSym(clH);
        if (sym < 16) {
          lengths[i++] = sym;
        } else {
          let prev = 0;
          let rep;
          if (sym === 16) {
            if (i === 0) throw new Error('inflate: repeat with no previous length');
            prev = lengths[i - 1];
            rep = 3 + bits(2);
          } else if (sym === 17) {
            rep = 3 + bits(3);
          } else {
            rep = 11 + bits(7);
          }
          if (i + rep > hlit + hdist) throw new Error('inflate: too many code lengths');
          while (rep--) lengths[i++] = prev;
        }
      }
      inflateBlock(buildHuffman(lengths.subarray(0, hlit)), buildHuffman(lengths.subarray(hlit)));
    } else {
      throw new Error('inflate: invalid block type');
    }
  }
  return out.slice(0, outPos);
}

/**
 * 解压 zlib 封装（2 字节头 + DEFLATE + Adler-32）。
 * @param {Uint8Array} src
 * @returns {Uint8Array}
 */
export function inflate(src) {
  if (src.length < 6) throw new Error('inflate: zlib stream too short');
  const cmf = src[0];
  const flg = src[1];
  if ((cmf & 0x0f) !== 8) throw new Error('inflate: unsupported compression method');
  if (((cmf << 8) | flg) % 31 !== 0) throw new Error('inflate: bad zlib header');
  if (flg & 0x20) throw new Error('inflate: preset dictionary not supported');
  return inflateRaw(src, 2);
}

// ---------------------------------------------------------------------------
// 2. PNG 解码
// ---------------------------------------------------------------------------

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const VALID_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
// Adam7: [xStart, yStart, xStep, yStep]
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** 就地还原一个（子）图像的逐行滤波。返回 data 中的 scanline 起点（跳过滤波字节）。 */
function unfilter(data, offset, rowBytes, rows, bpp) {
  let prev = null; // 上一行起点
  let p = offset;
  for (let y = 0; y < rows; y++) {
    const ft = data[p];
    const cur = p + 1;
    for (let i = 0; i < rowBytes; i++) {
      const x = data[cur + i];
      const a = i >= bpp ? data[cur + i - bpp] : 0;
      const b = prev !== null ? data[prev + i] : 0;
      const c = prev !== null && i >= bpp ? data[prev + i - bpp] : 0;
      let v;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: v = x + paeth(a, b, c); break;
        default: throw new Error(`PNG: invalid filter type ${ft}`);
      }
      data[cur + i] = v & 0xff;
    }
    prev = cur;
    p = cur + rowBytes;
  }
}

/**
 * 解码 PNG（支持所有颜色类型、位深与 Adam7 隔行）。
 * 输出统一为 8 位 RGBA。
 * @param {Uint8Array} buf
 * @returns {{width:number,height:number,data:Uint8Array}} data 长度 = width*height*4
 */
export function decodePng(buf) {
  if (!(buf instanceof Uint8Array)) throw new TypeError('decodePng: expected Uint8Array/Buffer');
  if (buf.length < 8 || PNG_SIG.some((b, i) => buf[i] !== b)) throw new Error('PNG: bad signature');

  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idat = [];
  let sawEnd = false;

  while (pos + 8 <= buf.length && !sawEnd) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const body = pos + 8;
    if (body + len + 4 > buf.length) throw new Error('PNG: truncated chunk');
    const chunk = buf.subarray(body, body + len);
    if (type === 'IHDR') {
      if (len !== 13) throw new Error('PNG: bad IHDR');
      ihdr = {
        width: dv.getUint32(body),
        height: dv.getUint32(body + 4),
        depth: buf[body + 8],
        colorType: buf[body + 9],
        compression: buf[body + 10],
        filter: buf[body + 11],
        interlace: buf[body + 12],
      };
    } else if (type === 'PLTE') {
      palette = chunk;
    } else if (type === 'tRNS') {
      trns = chunk;
    } else if (type === 'IDAT') {
      idat.push(chunk);
    } else if (type === 'IEND') {
      sawEnd = true;
    }
    pos = body + len + 4; // 跳过 CRC
  }

  if (!ihdr) throw new Error('PNG: missing IHDR');
  const { width, height, depth, colorType, interlace } = ihdr;
  if (!(colorType in CHANNELS)) throw new Error(`PNG: unsupported color type ${colorType}`);
  if (!VALID_DEPTHS[colorType].includes(depth)) throw new Error(`PNG: invalid bit depth ${depth} for color type ${colorType}`);
  if (ihdr.compression !== 0 || ihdr.filter !== 0) throw new Error('PNG: unsupported compression/filter method');
  if (interlace !== 0 && interlace !== 1) throw new Error('PNG: invalid interlace method');
  if (!width || !height) throw new Error('PNG: zero-sized image');
  if (width * height > 64 * 1024 * 1024) throw new Error('PNG: image too large');
  if (colorType === 3 && !palette) throw new Error('PNG: missing PLTE');
  if (!idat.length) throw new Error('PNG: missing IDAT');

  let total = 0;
  for (const c of idat) total += c.length;
  const z = new Uint8Array(total);
  let zp = 0;
  for (const c of idat) { z.set(c, zp); zp += c.length; }
  const raw = inflate(z);

  const channels = CHANNELS[colorType];
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8Array(width * height * 4);

  const passes = interlace
    ? ADAM7.map(([x0, y0, dx, dy]) => ({
        x0, y0, dx, dy,
        w: Math.ceil((width - x0) / dx),
        h: Math.ceil((height - y0) / dy),
      }))
    : [{ x0: 0, y0: 0, dx: 1, dy: 1, w: width, h: height }];

  const maxVal = (1 << Math.min(depth, 8)) - 1;
  const tr16 = trns && (colorType === 0 || colorType === 2)
    ? Array.from({ length: channels }, (_, i) => (trns[i * 2] << 8) | trns[i * 2 + 1])
    : null;

  // 读取第 idx 个样本（行内），返回原始值（16 位时返回完整 16 位值）
  const sample = (rowStart, idx) => {
    if (depth === 8) return raw[rowStart + idx];
    if (depth === 16) return (raw[rowStart + idx * 2] << 8) | raw[rowStart + idx * 2 + 1];
    const bitPos = idx * depth;
    const byte = raw[rowStart + (bitPos >> 3)];
    return (byte >> (8 - depth - (bitPos & 7))) & maxVal;
  };
  const to8 = (v) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / maxVal));

  let off = 0;
  for (const ps of passes) {
    if (ps.w === 0 || ps.h === 0) continue;
    const rowBytes = Math.ceil((ps.w * bitsPerPixel) / 8);
    const need = ps.h * (rowBytes + 1);
    if (off + need > raw.length) throw new Error('PNG: image data too short');
    unfilter(raw, off, rowBytes, ps.h, bpp);
    for (let y = 0; y < ps.h; y++) {
      const rowStart = off + y * (rowBytes + 1) + 1;
      const oy = ps.y0 + y * ps.dy;
      for (let x = 0; x < ps.w; x++) {
        const o = (oy * width + ps.x0 + x * ps.dx) * 4;
        let r, g, b, a = 255;
        if (colorType === 0) {
          const v = sample(rowStart, x);
          r = g = b = to8(v);
          if (tr16 && v === tr16[0]) a = 0;
        } else if (colorType === 2) {
          const rv = sample(rowStart, x * 3);
          const gv = sample(rowStart, x * 3 + 1);
          const bv = sample(rowStart, x * 3 + 2);
          r = to8(rv); g = to8(gv); b = to8(bv);
          if (tr16 && rv === tr16[0] && gv === tr16[1] && bv === tr16[2]) a = 0;
        } else if (colorType === 3) {
          const i = sample(rowStart, x);
          if (i * 3 + 2 >= palette.length) throw new Error('PNG: palette index out of range');
          r = palette[i * 3]; g = palette[i * 3 + 1]; b = palette[i * 3 + 2];
          if (trns && i < trns.length) a = trns[i];
        } else if (colorType === 4) {
          r = g = b = to8(sample(rowStart, x * 2));
          a = to8(sample(rowStart, x * 2 + 1));
        } else {
          r = to8(sample(rowStart, x * 4));
          g = to8(sample(rowStart, x * 4 + 1));
          b = to8(sample(rowStart, x * 4 + 2));
          a = to8(sample(rowStart, x * 4 + 3));
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
      }
    }
    off += need;
  }
  return { width, height, data: out };
}

// ---------------------------------------------------------------------------
// 3. 按色值容差生成二值图
// ---------------------------------------------------------------------------

/**
 * 解析颜色：'#rgb' / '#rrggbb' / [r,g,b] / {r,g,b}。
 * @returns {[number,number,number]}
 */
export function parseColor(color) {
  let rgb;
  if (typeof color === 'string') {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
    if (!m) throw new Error(`Invalid color: ${color}`);
    let h = m[1];
    if (h.length === 3) h = h.replace(/./g, (c) => c + c);
    rgb = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  } else if (Array.isArray(color) && color.length >= 3) {
    rgb = [color[0], color[1], color[2]];
  } else if (color && typeof color === 'object' && 'r' in color) {
    rgb = [color.r, color.g, color.b];
  } else {
    throw new Error('Invalid color');
  }
  if (!rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) throw new Error('Invalid color: components must be integers 0-255');
  return rgb;
}

/**
 * 按目标色与容差生成二值图。
 * 像素与目标色的 RGB 欧氏距离 <= tolerance 且 alpha >= alphaThreshold 时为前景(1)。
 * @param {{width:number,height:number,data:Uint8Array}} image decodePng 的输出
 * @param {string|number[]|{r:number,g:number,b:number}} color 目标色
 * @param {{tolerance?:number, alphaThreshold?:number}} [opts] tolerance 默认 30（0-441.67）
 * @returns {{width:number,height:number,data:Uint8Array}} data 每像素 0/1
 */
export function binarizeByColor(image, color, opts = {}) {
  const { tolerance = 30, alphaThreshold = 128 } = opts;
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('tolerance must be a non-negative number');
  const [tr, tg, tb] = parseColor(color);
  const { width, height, data } = image;
  if (data.length !== width * height * 4) throw new Error('binarizeByColor: image data size mismatch');
  const t2 = tolerance * tolerance;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (data[p + 3] < alphaThreshold) continue;
    const dr = data[p] - tr;
    const dg = data[p + 1] - tg;
    const db = data[p + 2] - tb;
    if (dr * dr + dg * dg + db * db <= t2) mask[i] = 1;
  }
  return { width, height, data: mask };
}

/**
 * 便捷函数：解码 PNG 并按色值容差得到二值图。
 * @param {Uint8Array} pngBuffer
 * @param {string|number[]|{r:number,g:number,b:number}} color
 * @param {{tolerance?:number, alphaThreshold?:number}} [opts]
 */
export function decodeMask(pngBuffer, color, opts) {
  return binarizeByColor(decodePng(pngBuffer), color, opts);
}

// ---------------------------------------------------------------------------
// 4. 去噪、填孔、轮廓追踪（任务 1.2）
//
// 二值图格式与 binarizeByColor 一致：{ width, height, data: Uint8Array }，
// data 每像素 0/1（本节函数把任意非 0 值视为前景，输出统一为 0/1）。
// 前景使用 8 连通，背景（孔洞）使用 4 连通，二者互为对偶，
// 因此每个前景连通域恰有一条外轮廓，孔洞轮廓都归属于包围它的连通域。
// ---------------------------------------------------------------------------

/** 校验二值图结构。 */
function assertMask(mask, fn) {
  if (!mask || !Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width <= 0 || mask.height <= 0) {
    throw new Error(`${fn}: invalid mask size`);
  }
  if (!(mask.data instanceof Uint8Array) || mask.data.length !== mask.width * mask.height) {
    throw new Error(`${fn}: mask data size mismatch`);
  }
}

function checkConnectivity(connectivity, fn) {
  if (connectivity !== 4 && connectivity !== 8) throw new Error(`${fn}: connectivity must be 4 or 8`);
}

/**
 * 连通域标记（BFS，非递归）。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{connectivity?:4|8, target?:0|1}} [opts] connectivity 默认 8；target=1 标记前景（默认），0 标记背景
 * @returns {{width:number,height:number,labels:Int32Array,count:number,areas:number[],
 *   bboxes:{x0:number,y0:number,x1:number,y1:number}[],touchesBorder:boolean[]}}
 *   labels 中 0 表示非目标像素，1..count 为连通域编号；areas/bboxes/touchesBorder 以 label-1 为下标。
 *   bboxes 为像素闭区间（x1、y1 含）。
 */
export function labelComponents(mask, opts = {}) {
  const { connectivity = 8, target = 1 } = opts;
  assertMask(mask, 'labelComponents');
  checkConnectivity(connectivity, 'labelComponents');
  const { width: w, height: h, data } = mask;
  const want = target ? 1 : 0;
  const labels = new Int32Array(w * h);
  const areas = [];
  const bboxes = [];
  const touchesBorder = [];
  const stack = new Int32Array(w * h);
  const diag = connectivity === 8;
  let count = 0;

  for (let start = 0; start < labels.length; start++) {
    if (labels[start] || (data[start] ? 1 : 0) !== want) continue;
    count++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = count;
    let area = 0;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!diag && dx !== 0 && dy !== 0)) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (labels[q] || (data[q] ? 1 : 0) !== want) continue;
          labels[q] = count;
          stack[sp++] = q;
        }
      }
    }
    areas.push(area);
    bboxes.push({ x0, y0, x1, y1 });
    touchesBorder.push(x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1);
  }
  return { width: w, height: h, labels, count, areas, bboxes, touchesBorder };
}

/**
 * 去除面积小于 minArea 的前景连通域（孤立噪点）。返回新二值图，不修改入参。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{minArea?:number, connectivity?:4|8}} [opts] minArea 默认 16（像素数），connectivity 默认 8
 */
export function removeSmallComponents(mask, opts = {}) {
  const { minArea = 16, connectivity = 8 } = opts;
  if (!Number.isFinite(minArea) || minArea < 0) throw new Error('removeSmallComponents: minArea must be a non-negative number');
  const cc = labelComponents(mask, { connectivity, target: 1 });
  const out = new Uint8Array(mask.data.length);
  const keep = cc.areas.map((a) => a >= minArea);
  for (let i = 0; i < out.length; i++) {
    const l = cc.labels[i];
    if (l && keep[l - 1]) out[i] = 1;
  }
  return { width: mask.width, height: mask.height, data: out };
}

/**
 * 填孔：把不与图像边界相连的背景连通域（4 连通）填为前景。返回新二值图，不修改入参。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{maxHoleArea?:number}} [opts] 面积 <= maxHoleArea 的孔才会被填，默认 Infinity（全部填满）
 */
export function fillHoles(mask, opts = {}) {
  const { maxHoleArea = Infinity } = opts;
  if (typeof maxHoleArea !== 'number' || Number.isNaN(maxHoleArea) || maxHoleArea < 0) {
    throw new Error('fillHoles: maxHoleArea must be a non-negative number');
  }
  const bg = labelComponents(mask, { connectivity: 4, target: 0 });
  const out = new Uint8Array(mask.data.length);
  const fill = bg.areas.map((a, i) => !bg.touchesBorder[i] && a <= maxHoleArea);
  for (let i = 0; i < out.length; i++) {
    const l = bg.labels[i];
    out[i] = mask.data[i] || (l && fill[l - 1]) ? 1 : 0;
  }
  return { width: mask.width, height: mask.height, data: out };
}

/**
 * 去噪 + 填孔：先去除小连通域，再填孔。返回新二值图。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{minArea?:number, maxHoleArea?:number, connectivity?:4|8}} [opts]
 */
export function denoiseMask(mask, opts = {}) {
  const { minArea, maxHoleArea, connectivity } = opts;
  const cleaned = removeSmallComponents(mask, { minArea, connectivity });
  return fillHoles(cleaned, { maxHoleArea });
}

// marching squares 查表。
// 每个 2x2 单元的四个角取像素中心：a=左上 b=右上 c=右下 d=左下；
// 边中点：T=上 R=右 B=下 L=左（单元内部坐标 a=(0,0) b=(1,0) c=(1,1) d=(0,1)）。
// 线段方向约定：前景恒在行进方向的“正叉积”侧（屏幕坐标，y 向下），
// 这样全部线段首尾相接，不需要再判断方向。
// 鞍点（对角两个前景角）按前景 8 连通处理，使轮廓与 labelComponents(8) 一致。
const T = 0, R = 1, B = 2, L = 3;
const MID = [[2, 1], [3, 2], [2, 3], [1, 2]]; // 以 2 倍坐标表示的边中点偏移（T,R,B,L），角 a 的中心为 (1,1)
const MS_SEGMENTS = [
  [],                    // 0000
  [[T, L]],              // a
  [[R, T]],              // b
  [[R, L]],              // a,b
  [[B, R]],              // c
  [[T, R], [B, L]],      // a,c（鞍点，前景相连）
  [[B, T]],              // b,c
  [[B, L]],              // a,b,c
  [[L, B]],              // d
  [[T, B]],              // a,d
  [[L, T], [R, B]],      // b,d（鞍点，前景相连）
  [[R, B]],              // a,b,d
  [[L, R]],              // c,d
  [[T, R]],              // a,c,d
  [[L, T]],              // b,c,d
  [],                    // 1111
];
// 表索引 = a | b<<1 | c<<2 | d<<3。

/** 多边形有向面积（鞋带公式，输入为 2 倍整数坐标时结果为 4 倍面积）。 */
function shoelace(pts) {
  let s = 0;
  for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
    s += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return s / 2;
}

/** 去掉共线点（输入输出均为整数坐标环，首尾不重复）。 */
function dropCollinear(pts) {
  const n = pts.length;
  if (n < 4) return pts;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = pts[(i + n - 1) % n];
    const c = pts[i];
    const q = pts[(i + 1) % n];
    if ((c[0] - p[0]) * (q[1] - c[1]) - (c[1] - p[1]) * (q[0] - c[0]) !== 0) out.push(c);
  }
  return out.length >= 3 ? out : pts;
}

/**
 * 对二值图做 marching squares 轮廓追踪，输出每个前景连通域（8 连通）的闭合折线。
 *
 * 坐标系：像素坐标，像素 (x,y) 覆盖 [x,x+1]×[y,y+1]，原点在左上角，y 向下，
 * 因此所有顶点落在 [0,width]×[0,height] 内。顶点位于相邻像素中心连线的中点
 * （即像素边的中点），单像素的轮廓是一个菱形。
 *
 * 折线为隐式闭合（末点不重复首点）。外轮廓的有向面积 > 0，孔洞轮廓 < 0
 * （按 y 向下的屏幕坐标计算，外轮廓在屏幕上为顺时针）。
 *
 * 追踪前不做去噪；需要时请先调用 denoiseMask，或直接用 extractContours。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{simplifyCollinear?:boolean}} [opts] simplifyCollinear 默认 true，去掉直线上的冗余顶点
 * @returns {{label:number, area:number, bbox:{x0:number,y0:number,x1:number,y1:number},
 *   outer:[number,number][], holes:[number,number][][]}[]}
 *   area 为连通域像素数；结果按连通域扫描顺序（先上后下、先左后右）排序，label 从 1 起。
 */
export function traceContours(mask, opts = {}) {
  const { simplifyCollinear = true } = opts;
  assertMask(mask, 'traceContours');
  const { width: w, height: h, data } = mask;
  const cc = labelComponents(mask, { connectivity: 8, target: 1 });
  const lab = cc.labels;
  const stride = 2 * w + 2; // 2 倍坐标 x 范围 0..2w
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[y * w + x] ? 1 : 0);

  // 收集有向线段：起点 key -> {end 坐标, 归属 label}
  const next = new Map();
  for (let cy = -1; cy < h; cy++) {
    for (let cx = -1; cx < w; cx++) {
      const a = at(cx, cy), b = at(cx + 1, cy), c = at(cx + 1, cy + 1), d = at(cx, cy + 1);
      const idx = a | (b << 1) | (c << 2) | (d << 3);
      if (idx === 0 || idx === 15) continue;
      // 该单元中任一前景角都与该线段属于同一连通域（鞍点按 8 连通处理）
      let owner = 0;
      if (a) owner = lab[cy * w + cx];
      else if (b) owner = lab[cy * w + cx + 1];
      else if (c) owner = lab[(cy + 1) * w + cx + 1];
      else owner = lab[(cy + 1) * w + cx];
      for (const [from, to] of MS_SEGMENTS[idx]) {
        const sx = 2 * cx + MID[from][0], sy = 2 * cy + MID[from][1];
        const ex = 2 * cx + MID[to][0], ey = 2 * cy + MID[to][1];
        next.set(sy * stride + sx, { ex, ey, owner });
      }
    }
  }

  // 串联成环
  const results = Array.from({ length: cc.count }, (_, i) => ({
    label: i + 1,
    area: cc.areas[i],
    bbox: cc.bboxes[i],
    outer: null,
    holes: [],
  }));
  const loops = Array.from({ length: cc.count }, () => []);
  const visited = new Set();
  for (const [startKey, seg0] of next) {
    if (visited.has(startKey)) continue;
    const pts = [];
    let key = startKey;
    let seg = seg0;
    while (seg && !visited.has(key)) {
      visited.add(key);
      pts.push([key % stride, (key - (key % stride)) / stride]);
      key = seg.ey * stride + seg.ex;
      seg = next.get(key);
    }
    if (key !== startKey) throw new Error('traceContours: contour is not closed (internal error)');
    loops[seg0.owner - 1].push(simplifyCollinear ? dropCollinear(pts) : pts);
  }

  for (let i = 0; i < cc.count; i++) {
    let best = -1;
    let bestArea = -Infinity;
    const areas = loops[i].map((p) => shoelace(p));
    areas.forEach((a, k) => { if (a > bestArea) { bestArea = a; best = k; } });
    // 方向约定保证外轮廓面积为正、孔洞为负；取面积最大者作外轮廓
    const toPx = (pts) => pts.map(([x, y]) => [x / 2, y / 2]);
    results[i].outer = toPx(loops[i][best]);
    results[i].holes = loops[i].filter((_, k) => k !== best).map(toPx);
  }
  return results;
}

/**
 * 一步完成：去噪、填孔、轮廓追踪。
 * @param {{width:number,height:number,data:Uint8Array}} mask binarizeByColor / decodeMask 的输出
 * @param {{minArea?:number, maxHoleArea?:number, connectivity?:4|8, simplifyCollinear?:boolean}} [opts]
 * @returns {ReturnType<typeof traceContours>}
 */
export function extractContours(mask, opts = {}) {
  const { simplifyCollinear, ...cleanOpts } = opts;
  return traceContours(denoiseMask(mask, cleanOpts), { simplifyCollinear });
}

// ---------------------------------------------------------------------------
// 5. 折线简化、贝塞尔拟合、归一化与 SVG 输出（任务 1.3）
//
// 流水线：轮廓（像素坐标）→ 归一化到 viewBox（等比缩放）→ 夹取 → RDP 简化
// → 闭合三次贝塞尔拟合（控制点夹取）→ 四舍五入 → 'M … C … Z'。
// 简化与拟合都在 viewBox 空间进行，因此 epsilon 的单位是 viewBox 单位，
// 与掩膜图的分辨率无关。
// ---------------------------------------------------------------------------

/** 目标 viewBox：`0 0 560 920`。 */
export const VIEWBOX = Object.freeze({ width: 560, height: 920 });
export const VIEWBOX_STRING = `0 0 ${VIEWBOX.width} ${VIEWBOX.height}`;

const clampNum = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 点到线段的距离。 */
function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = clampNum(t, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** 去掉相邻重复点（含首尾重复），返回新数组。 */
function dedupeRing(points) {
  const out = [];
  for (const p of points) {
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

/** 开折线 RDP（迭代实现，避免深递归）。返回保留点的下标标记，两端点必保留。 */
function rdpKeep(pts, epsilon) {
  const n = pts.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    let maxD = -1;
    let idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = distToSegment(pts[i], pts[lo], pts[hi]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx >= 0 && maxD > epsilon) {
      keep[idx] = 1;
      stack.push([lo, idx], [idx, hi]);
    }
  }
  return keep;
}

/**
 * Ramer-Douglas-Peucker 折线简化。
 *
 * 闭合折线（默认）为隐式闭合（末点不重复首点）。起点任意会让结果依赖输入的起始位置，
 * 因此先取离第 0 点最远的点作为第二个锚点，把环拆成两条开折线分别简化再拼接，
 * 这两个锚点必然保留。
 *
 * 结果不足 3 个点（闭合）时返回去重后的原折线，保证仍是合法多边形。
 * @param {[number,number][]} points
 * @param {number} epsilon 最大允许偏差（>= 0）
 * @param {{closed?:boolean}} [opts] closed 默认 true
 * @returns {[number,number][]} 新数组，点对象与输入共享
 */
export function simplifyPolyline(points, epsilon, opts = {}) {
  const { closed = true } = opts;
  if (!Array.isArray(points)) throw new TypeError('simplifyPolyline: points must be an array');
  if (!Number.isFinite(epsilon) || epsilon < 0) throw new Error('simplifyPolyline: epsilon must be a non-negative number');
  if (!closed) {
    const pts = dedupeRing(points);
    if (pts.length < 3) return pts;
    const keep = rdpKeep(pts, epsilon);
    return pts.filter((_, i) => keep[i]);
  }
  let pts = dedupeRing(points);
  if (pts.length <= 3) return pts;
  // 先把环旋转到字典序最小的点（x 小者优先，其次 y），使结果与输入的起点无关
  let first = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] < pts[first][0] || (pts[i][0] === pts[first][0] && pts[i][1] < pts[first][1])) first = i;
  }
  if (first) pts = pts.slice(first).concat(pts.slice(0, first));
  let far = 1;
  let farD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > farD) { farD = d; far = i; }
  }
  const chainA = pts.slice(0, far + 1);
  const chainB = pts.slice(far).concat([pts[0]]);
  const ka = rdpKeep(chainA, epsilon);
  const kb = rdpKeep(chainB, epsilon);
  const out = [];
  chainA.forEach((p, i) => { if (ka[i]) out.push(p); });
  chainB.forEach((p, i) => { if (kb[i] && i !== 0 && i !== chainB.length - 1) out.push(p); });
  return out.length >= 3 ? out : pts;
}

/**
 * 把闭合折线拟合为闭合三次贝塞尔曲线（经过所有给定顶点）。
 *
 * 每个顶点的切线方向取其两个邻点连线方向（Catmull-Rom 的方向），
 * 手柄长度取相邻线段长度 × smoothness，而不是均匀 Catmull-Rom 的固定比例，
 * 这样顶点间距悬殊时不会产生大幅过冲。smoothness=0 退化为直线段。
 * 所有控制点都被夹取到 bounds 内（曲线位于控制点凸包内，因此整条曲线也在 bounds 内）。
 * @param {[number,number][]} points 至少 3 个点，隐式闭合
 * @param {{smoothness?:number, bounds?:{width:number,height:number}}} [opts]
 *   smoothness 默认 1/3（范围 0..1）；bounds 默认 VIEWBOX
 * @returns {{start:[number,number], segments:{c1:[number,number],c2:[number,number],p:[number,number]}[]}}
 *   最后一段的终点等于 start。
 */
export function fitClosedBezier(points, opts = {}) {
  const { smoothness = 1 / 3, bounds = VIEWBOX } = opts;
  if (!Number.isFinite(smoothness) || smoothness < 0 || smoothness > 1) throw new Error('fitClosedBezier: smoothness must be within [0,1]');
  const pts = dedupeRing(points);
  const n = pts.length;
  if (n < 3) throw new Error('fitClosedBezier: need at least 3 distinct points');
  const clampPt = (x, y) => [clampNum(x, 0, bounds.width), clampNum(y, 0, bounds.height)];
  const unitTangent = (a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    return l === 0 ? [0, 0] : [dx / l, dy / l];
  };
  const segments = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i + n - 1) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const h = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * smoothness;
    const t1 = unitTangent(p0, p2);
    const t2 = unitTangent(p1, p3);
    segments.push({
      c1: clampPt(p1[0] + t1[0] * h, p1[1] + t1[1] * h),
      c2: clampPt(p2[0] - t2[0] * h, p2[1] - t2[1] * h),
      p: clampPt(p2[0], p2[1]),
    });
  }
  return { start: clampPt(pts[0][0], pts[0][1]), segments };
}

/**
 * 计算像素坐标到 viewBox 的等比缩放变换：`x' = x*scale + tx`。
 *
 * - fit='image'（默认）：把整张掩膜图（0..width × 0..height）等比缩放并居中放入 viewBox。
 *   同一张掩膜里的所有部件使用同一变换，相对位置不变。
 * - fit='content'：把轮廓的包围盒等比缩放并居中放入 viewBox（四周留 padding）。
 *
 * 两种模式下缩放因子都取宽高两个方向中较小者，保持宽高比。
 * @param {{width:number,height:number}} size 掩膜图尺寸
 * @param {{fit?:'image'|'content', contours?:{outer:[number,number][]}[], padding?:number,
 *   viewBox?:{width:number,height:number}}} [opts] fit='content' 时需要 contours
 * @returns {{scale:number, tx:number, ty:number}}
 */
export function computeViewBoxTransform(size, opts = {}) {
  const { fit = 'image', contours = [], padding = 0, viewBox = VIEWBOX } = opts;
  if (fit !== 'image' && fit !== 'content') throw new Error("computeViewBoxTransform: fit must be 'image' or 'content'");
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= Math.min(viewBox.width, viewBox.height)) {
    throw new Error('computeViewBoxTransform: invalid padding');
  }
  let x0 = 0, y0 = 0, x1 = size.width, y1 = size.height;
  let pad = 0;
  if (fit === 'content') {
    pad = padding;
    x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
    for (const c of contours) {
      for (const [x, y] of c.outer) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (!Number.isFinite(x0)) { x0 = 0; y0 = 0; x1 = size.width; y1 = size.height; }
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (!(bw > 0) || !(bh > 0)) throw new Error('computeViewBoxTransform: empty source box');
  const scale = Math.min((viewBox.width - 2 * pad) / bw, (viewBox.height - 2 * pad) / bh);
  return {
    scale,
    tx: (viewBox.width - bw * scale) / 2 - x0 * scale,
    ty: (viewBox.height - bh * scale) / 2 - y0 * scale,
  };
}

/** 应用变换并夹取到 viewBox，抹掉浮点误差带来的越界。 */
function transformRing(ring, t, vb) {
  return ring.map(([x, y]) => [clampNum(x * t.scale + t.tx, 0, vb.width), clampNum(y * t.scale + t.ty, 0, vb.height)]);
}

/** 数值格式化：保留 precision 位小数，去尾零，避免 "-0"。 */
function fmtNum(v, precision) {
  const r = Number(v.toFixed(precision));
  return String(r === 0 ? 0 : r);
}

/**
 * 把一个已归一化（viewBox 空间）的闭合折线转为一个闭合子路径 `M … C … Z`。
 * @param {[number,number][]} ring
 * @param {{epsilon?:number, smoothness?:number, precision?:number, curve?:boolean,
 *   viewBox?:{width:number,height:number}}} [opts]
 *   epsilon 默认 0.5（viewBox 单位）；precision 默认 2；curve=false 输出 `M … L … Z`
 * @returns {string} 无法形成多边形（少于 3 个点）时返回 ''
 */
export function ringToPathData(ring, opts = {}) {
  const { epsilon = 0.5, smoothness = 1 / 3, precision = 2, curve = true, viewBox = VIEWBOX } = opts;
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) throw new Error('ringToPathData: precision must be an integer within [0,6]');
  const clamped = ring.map(([x, y]) => [clampNum(x, 0, viewBox.width), clampNum(y, 0, viewBox.height)]);
  const simple = simplifyPolyline(clamped, epsilon, { closed: true });
  if (simple.length < 3) return '';
  const f = (v) => fmtNum(v, precision);
  if (!curve) {
    return `M${f(simple[0][0])} ${f(simple[0][1])}${simple.slice(1).map(([x, y]) => `L${f(x)} ${f(y)}`).join('')}Z`;
  }
  const { start, segments } = fitClosedBezier(simple, { smoothness, bounds: viewBox });
  let d = `M${f(start[0])} ${f(start[1])}`;
  segments.forEach((s, i) => {
    // 最后一段显式回到起点，保证闭合且与 M 的坐标逐字符一致
    const end = i === segments.length - 1 ? start : s.p;
    d += `C${f(s.c1[0])} ${f(s.c1[1])} ${f(s.c2[0])} ${f(s.c2[1])} ${f(end[0])} ${f(end[1])}`;
  });
  return `${d}Z`;
}

function checkPathOpts(opts) {
  const { epsilon = 0.5, smoothness = 1 / 3, precision = 2 } = opts;
  if (!Number.isFinite(epsilon) || epsilon < 0) throw new Error('epsilon must be a non-negative number');
  if (!Number.isFinite(smoothness) || smoothness < 0 || smoothness > 1) throw new Error('smoothness must be within [0,1]');
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) throw new Error('precision must be an integer within [0,6]');
}

/**
 * 掩膜 → 每个连通域一条 path（外轮廓 + 孔轮廓合为一个 d，孔使用 evenodd 填充规则）。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {{contours?:ReturnType<typeof traceContours>, fit?:'image'|'content', padding?:number,
 *   epsilon?:number, smoothness?:number, precision?:number, curve?:boolean,
 *   minArea?:number, maxHoleArea?:number, connectivity?:4|8, simplifyCollinear?:boolean}} [opts]
 *   传入 contours 时跳过去噪与追踪；否则调用 extractContours。
 *   注意：extractContours 默认会填满所有孔，需要保留孔时设置 maxHoleArea（例如 0）。
 * @returns {{label:number, area:number, bbox:{x0:number,y0:number,x1:number,y1:number}, holeCount:number, d:string}[]}
 *   bbox 为源像素坐标；d 为 viewBox 坐标。
 */
export function maskToPaths(mask, opts = {}) {
  assertMask(mask, 'maskToPaths');
  checkPathOpts(opts);
  const { contours: given, fit, padding, minArea, maxHoleArea, connectivity, simplifyCollinear, ...pathOpts } = opts;
  const contours = given ?? extractContours(mask, { minArea, maxHoleArea, connectivity, simplifyCollinear });
  if (!contours.length) return [];
  const t = computeViewBoxTransform(mask, { fit, padding, contours });
  const out = [];
  for (const c of contours) {
    const outerD = ringToPathData(transformRing(c.outer, t, VIEWBOX), pathOpts);
    if (!outerD) continue; // 外轮廓退化则整个连通域丢弃（孔失去意义）
    const holeDs = c.holes.map((h) => ringToPathData(transformRing(h, t, VIEWBOX), pathOpts)).filter(Boolean);
    out.push({ label: c.label, area: c.area, bbox: c.bbox, holeCount: holeDs.length, d: outerD + holeDs.join('') });
  }
  return out;
}

/**
 * 掩膜 → 一条合并的 SVG path 数据（所有连通域）。
 * 含孔时 fillRule 为 'evenodd'，否则为 'nonzero'。
 * 若给出 expectedParts，同时返回 review（见 comparePartCount）。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {Parameters<typeof maskToPaths>[1] & {expectedParts?:number}} [opts]
 * @returns {{d:string, fillRule:'evenodd'|'nonzero', componentCount:number, hasHoles:boolean,
 *   components:ReturnType<typeof maskToPaths>, review?:ReturnType<typeof comparePartCount>}}
 */
export function maskToPath(mask, opts = {}) {
  const { expectedParts, ...rest } = opts;
  const components = maskToPaths(mask, rest);
  const hasHoles = components.some((c) => c.holeCount > 0);
  const result = {
    d: components.map((c) => c.d).join(''),
    fillRule: hasHoles ? 'evenodd' : 'nonzero',
    componentCount: components.length,
    hasHoles,
    components,
  };
  if (expectedParts !== undefined) result.review = comparePartCount(components.length, expectedParts);
  return result;
}

/**
 * 掩膜 → 完整 SVG 字符串，`viewBox="0 0 560 920"`。没有前景时返回不含 path 的空 SVG。
 * @param {{width:number,height:number,data:Uint8Array}} mask
 * @param {Parameters<typeof maskToPath>[1] & {fill?:string, id?:string}} [opts]
 *   fill 为 #rgb/#rrggbb 或 'currentColor'，默认 '#000000'；id 仅允许小写字母、数字、下划线和连字符
 * @returns {string}
 */
export function maskToSvg(mask, opts = {}) {
  const { fill = '#000000', id, ...rest } = opts;
  if (typeof fill !== 'string' || !/^(#[0-9a-f]{3}|#[0-9a-f]{6}|currentColor)$/i.test(fill)) throw new Error('maskToSvg: invalid fill');
  if (id !== undefined && !/^[a-z0-9_-]+$/.test(id)) throw new Error('maskToSvg: invalid id');
  const { d, fillRule } = maskToPath(mask, rest);
  const head = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX_STRING}">`;
  if (!d) return `${head}</svg>\n`;
  const idAttr = id ? ` id="${id}"` : '';
  const rule = fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  return `${head}<path${idAttr} d="${d}" fill="${fill}"${rule}/></svg>\n`;
}

/**
 * 需求 2.3：比较抠出的色块数与任务声明的部件数。
 * 数量不一致时需要人工确认（任务进入 needs_review，保留中间结果）。
 * @param {number|unknown[]} detected 色块数，或轮廓/连通域数组（取其长度）
 * @param {number} expected 声明的部件数（非负整数）
 * @returns {{detected:number, expected:number, matches:boolean, needsReview:boolean,
 *   reason:'too_few'|'too_many'|null}}
 */
export function comparePartCount(detected, expected) {
  const n = Array.isArray(detected) ? detected.length : detected;
  if (!Number.isInteger(n) || n < 0) throw new Error('comparePartCount: detected must be a non-negative integer or an array');
  if (!Number.isInteger(expected) || expected < 0) throw new Error('comparePartCount: expected must be a non-negative integer');
  const matches = n === expected;
  return { detected: n, expected, matches, needsReview: !matches, reason: matches ? null : n < expected ? 'too_few' : 'too_many' };
}
