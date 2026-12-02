// 任务 3.2 单元测试：POST /api/jobs/:id/mask 上传限制与矢量化流转
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createJob, readJob, writeJob, handleMaskUploadRequest, validateMaskColor, validateMaskTolerance,
  MAX_MASK_BYTES, DEFAULT_MASK_COLOR, DEFAULT_MASK_TOLERANCE, MASK_FILE, MASK_REJECTED_FILE, CANDIDATE_FILE,
} from './jobs.mjs';

const T = new Date(2026, 11, 3, 10, 15, 0);
const ID = 'j_20261203_001';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-mask-test-'));
}

// ---- 测试用 PNG 编码（库代码不依赖 zlib，这里只为生成输入）----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 黑底、给定矩形为 color（默认白）的 RGBA PNG。rects: [x, y, w, h][] */
function makeMaskPng(width, height, rects, color = [255, 255, 255]) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const p = y * stride + 1 + x * 4;
      const inside = rects.some(([rx, ry, rw, rh]) => x >= rx && x < rx + rw && y >= ry && y < ry + rh);
      const [r, g, b] = inside ? color : [0, 0, 0];
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 位 RGBA
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const ONE_BLOCK = () => makeMaskPng(60, 90, [[10, 10, 30, 40]]);
const TWO_BLOCKS = () => makeMaskPng(60, 90, [[5, 5, 20, 20], [35, 50, 20, 25]]);

// ---- 测试服务器：与 dev-server 使用同一个 handleMaskUploadRequest ----

async function withServer(root, fn, { maxBytes } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = /^\/api\/jobs\/([^/]+)\/mask$/.exec(url.pathname);
    const { status, body } = m
      ? await handleMaskUploadRequest(req, m[1], { root, now: T, query: url.searchParams, maxBytes })
      : { status: 404, body: { ok: false, error: 'Unknown API endpoint' } };
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const post = async (id, body, { headers = { 'Content-Type': 'image/png' }, query = '' } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/jobs/${id}/mask${query}`, { method: 'POST', headers, body });
    return { status: res.status, json: await res.json() };
  };
  try {
    await fn(post, port);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

function newJob(root, extra = {}) {
  return createJob({ name: 'gan', layer: 'organs', style: 'minimal', root, now: T, ...extra }).job;
}
const jobDir = (root, id = ID) => path.join(root, 'jobs', id);

// ---- 参数校验 ----

test('validateMaskColor / validateMaskTolerance: 默认值与非法输入', () => {
  assert.equal(validateMaskColor(undefined), DEFAULT_MASK_COLOR);
  assert.equal(validateMaskColor('#FF00aa'), '#ff00aa');
  for (const c of ['', 'ff0000', '#fff', '#ff00', '#gg0000', 'red', '#ff0000;x', 7, {}]) {
    assert.throws(() => validateMaskColor(c), /Invalid color/);
  }
  assert.equal(validateMaskTolerance(undefined), DEFAULT_MASK_TOLERANCE);
  assert.equal(validateMaskTolerance('0'), 0);
  assert.equal(validateMaskTolerance('255'), 255);
  assert.equal(validateMaskTolerance(12), 12);
  for (const t of ['', '-1', '256', '1.5', '1e2', 'abc', ' 5', 256, -1, 1.5, NaN, Infinity, {}]) {
    assert.throws(() => validateMaskTolerance(t), /Invalid tolerance/);
  }
});

// ---- 合法上传 ----

test('HTTP: 合法上传 → ready，保存固定文件名 mask.png 与 candidate.svg', async () => {
  const root = tmpRoot();
  newJob(root);
  const png = ONE_BLOCK();
  await withServer(root, async (post) => {
    const r = await post(ID, png);
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    const job = r.json.job;
    assert.equal(job.status, 'ready');
    assert.equal(job.detectedParts, 1);
    assert.equal(job.review, undefined);
    assert.equal(job.maskColor, DEFAULT_MASK_COLOR);
    assert.equal(job.maskTolerance, DEFAULT_MASK_TOLERANCE);
    assert.deepEqual(job.maskSize, { width: 60, height: 90 });
    assert.deepEqual(readJob(ID, root), job);
  });
  const dir = jobDir(root);
  assert.deepEqual(fs.readFileSync(path.join(dir, MASK_FILE)), png);
  const svg = fs.readFileSync(path.join(dir, CANDIDATE_FILE), 'utf-8');
  assert.match(svg, /viewBox="0 0 560 920"/);
  assert.equal((svg.match(/<path /g) || []).length, 1);
  assert.match(svg, /d="M[^"]*Z"/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['candidate.svg', 'job.json', 'mask.png']); // 无临时文件残留
});

test('HTTP: 通过查询参数与请求头指定颜色和容差', async () => {
  const root = tmpRoot();
  newJob(root);
  newJob(root);
  const red = makeMaskPng(60, 90, [[10, 10, 30, 40]], [250, 5, 5]);
  await withServer(root, async (post) => {
    // 默认白色抠不到红色块 → 0 个部件 → needs_review
    const miss = await post(ID, red);
    assert.equal(miss.status, 200);
    assert.equal(miss.json.job.status, 'needs_review');
    assert.equal(miss.json.job.detectedParts, 0);

    // 查询参数（# 需要编码为 %23）
    const hit = await post('j_20261203_002', red, { query: '?color=%23ff0000&tolerance=20' });
    assert.equal(hit.json.job.status, 'ready');
    assert.equal(hit.json.job.maskColor, '#ff0000');
    assert.equal(hit.json.job.maskTolerance, 20);

    // 请求头；同一任务 needs_review 后可重新上传
    const hdr = await post(ID, red, { headers: { 'Content-Type': 'image/png', 'X-Mask-Color': '#FF0000', 'X-Mask-Tolerance': '20' } });
    assert.equal(hdr.status, 200);
    assert.equal(hdr.json.job.status, 'ready');
    assert.equal(hdr.json.job.review, undefined);
    assert.equal(hdr.json.job.maskColor, '#ff0000');
  });
});

test('HTTP: 非法的颜色或容差返回 400，且不写任何文件', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    for (const query of ['?color=red', '?color=ff0000', '?color=', '?tolerance=256', '?tolerance=-1', '?tolerance=1.5', '?tolerance=abc']) {
      const r = await post(ID, ONE_BLOCK(), { query });
      assert.equal(r.status, 400, query);
      assert.equal(r.json.ok, false);
    }
  });
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
  assert.equal(readJob(ID, root).status, 'created');
});

// ---- 需求 2.3：色块数不匹配 ----

test('HTTP: 色块数与 expectedParts 不一致 → needs_review，并保留中间结果', async () => {
  const root = tmpRoot();
  newJob(root, { expectedParts: 1 });
  newJob(root, { expectedParts: 3 });
  await withServer(root, async (post) => {
    const tooMany = await post(ID, TWO_BLOCKS());
    assert.equal(tooMany.status, 200);
    assert.equal(tooMany.json.job.status, 'needs_review');
    assert.equal(tooMany.json.job.detectedParts, 2);
    assert.deepEqual(tooMany.json.job.review, { reason: 'too_many', detected: 2, expected: 1 });

    const tooFew = await post('j_20261203_002', TWO_BLOCKS());
    assert.equal(tooFew.json.job.status, 'needs_review');
    assert.deepEqual(tooFew.json.job.review, { reason: 'too_few', detected: 2, expected: 3 });
  });
  for (const id of [ID, 'j_20261203_002']) {
    const files = fs.readdirSync(jobDir(root, id)).sort();
    assert.deepEqual(files, ['candidate.svg', 'job.json', 'mask.png']);
  }
  const svg = fs.readFileSync(path.join(jobDir(root), CANDIDATE_FILE), 'utf-8');
  assert.equal((svg.match(/M/g) || []).length >= 2, true);
});

test('HTTP: 色块数匹配 expectedParts=2 → ready', async () => {
  const root = tmpRoot();
  newJob(root, { expectedParts: 2 });
  await withServer(root, async (post) => {
    const r = await post(ID, TWO_BLOCKS());
    assert.equal(r.json.job.status, 'ready');
    assert.equal(r.json.job.detectedParts, 2);
  });
});

// ---- 类型限制 ----

test('HTTP: 非 PNG 的 Content-Type 返回 415，不写文件', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    for (const headers of [
      { 'Content-Type': 'image/jpeg' },
      { 'Content-Type': 'application/json' },
      { 'Content-Type': 'application/octet-stream' },
      { 'Content-Type': 'text/plain' },
      { 'Content-Type': 'image/svg+xml' },
      {},
    ]) {
      const r = await post(ID, ONE_BLOCK(), { headers });
      assert.equal(r.status, 415, JSON.stringify(headers));
      assert.equal(r.json.ok, false);
    }
    // 参数（如 charset）不影响类型判断；大小写不敏感
    const ok = await post(ID, ONE_BLOCK(), { headers: { 'Content-Type': 'IMAGE/PNG; foo=bar' } });
    assert.equal(ok.status, 200);
  });
});

test('HTTP: 伪造 Content-Type（声明 image/png 但内容不是 PNG）返回 415', async () => {
  const root = tmpRoot();
  newJob(root);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const almost = Buffer.from(ONE_BLOCK());
  almost[1] = 0x51; // 签名错一个字节
  await withServer(root, async (post) => {
    for (const body of [jpeg, svg, Buffer.from('GIF89a....'), Buffer.from('PNG'), almost]) {
      const r = await post(ID, body);
      assert.equal(r.status, 415);
      assert.match(r.json.error, /not a PNG/);
    }
  });
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
  assert.equal(readJob(ID, root).status, 'created');
});

test('HTTP: 空请求体返回 400', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    const r = await post(ID, Buffer.alloc(0));
    assert.equal(r.status, 400);
    assert.match(r.json.error, /empty/);
  });
});

// ---- 大小限制 ----

test('HTTP: 声明体积超过默认上限 5MB 返回 413，不读入内存、不写文件', async () => {
  const root = tmpRoot();
  newJob(root);
  const big = Buffer.concat([SIG, Buffer.alloc(MAX_MASK_BYTES)]); // 5MB + 8 字节
  await withServer(root, async (post) => {
    const r = await post(ID, big);
    assert.equal(r.status, 413);
    assert.equal(r.json.ok, false);
    // 服务端仍可继续处理后续请求
    const ok = await post(ID, ONE_BLOCK());
    assert.equal(ok.status, 200);
  });
});

test('HTTP: 恰好等于上限的请求不被拒绝（边界）', async () => {
  const root = tmpRoot();
  newJob(root);
  const png = ONE_BLOCK();
  await withServer(
    root,
    async (post) => {
      assert.equal((await post(ID, png)).status, 200);
    },
    { maxBytes: png.length },
  );
});

test('HTTP: 未声明长度的分块上传超限时返回 413（累计字节判断）', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(
    root,
    async (_post, port) => {
      const result = await new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: `/api/jobs/${ID}/mask`, method: 'POST', headers: { 'Content-Type': 'image/png', 'Transfer-Encoding': 'chunked' } },
          (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(raw) }));
          },
        );
        req.on('error', reject);
        req.write(SIG);
        for (let i = 0; i < 8; i++) req.write(Buffer.alloc(512));
        req.end();
      });
      assert.equal(result.status, 413);
      assert.equal(result.json.ok, false);
    },
    { maxBytes: 1024 },
  );
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
});

test('HTTP: 小体积但像素数巨大的 PNG（解压炸弹）返回 413', async () => {
  const root = tmpRoot();
  newJob(root);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(40000, 0);
  ihdr.writeUInt32BE(40000, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const bomb = Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc(16))), chunk('IEND', Buffer.alloc(0))]);
  await withServer(root, async (post) => {
    const r = await post(ID, bomb);
    assert.equal(r.status, 413);
    assert.match(r.json.error, /too large/);
  });
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
});

// ---- 任务 ID ----

test('HTTP: 任务不存在返回 404，且不会创建 jobs 目录', async () => {
  const root = tmpRoot();
  await withServer(root, async (post) => {
    const r = await post('j_20261203_999', ONE_BLOCK());
    assert.equal(r.status, 404);
    assert.match(r.json.error, /not found/i);
  });
  assert.equal(fs.existsSync(path.join(root, 'jobs')), false);
});

test('路径穿越与非法任务 ID 返回 400，且不会写到任务目录之外', async () => {
  const root = tmpRoot();
  newJob(root);
  const png = ONE_BLOCK();
  const req = (headers = { 'content-type': 'image/png' }) => ({ headers, on() {}, off() {}, resume() {} });
  for (const id of ['..', '../j_20261203_001', 'j_20261203_001/..', '..\\x', 'x_20261203_001', 'j_20261203_1', '', 'j_20261203_001\0']) {
    const r = await handleMaskUploadRequest(req(), id, { root, now: T });
    assert.equal(r.status, 400, JSON.stringify(id));
    assert.equal(r.body.ok, false);
  }
  await withServer(root, async (_post, port) => {
    // 用 http.request 发原始路径（fetch 会把 %2e%2e 规整成 ..）
    const rawPost = (urlPath) =>
      new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'image/png' } }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        r.on('error', reject);
        r.end(png);
      });
    // URL 解析会把 %2e%2e / .. 规整掉，路由因此匹配不上（404）；其余编码形式由 validateJobId 拒绝（400）
    for (const id of ['%2e%2e', '..']) {
      assert.equal(await rawPost(`/api/jobs/${id}/mask`), 404, id);
    }
    for (const id of ['..%2fj_20261203_001', 'j_20261203_001%2f..', '%00']) {
      assert.equal(await rawPost(`/api/jobs/${id}/mask`), 400, id);
    }
  });
  // 除 job.json 外没有任何文件被创建，jobs 目录之外也没有
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
  assert.deepEqual(fs.readdirSync(root), ['jobs']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'jobs')), [ID]);
});

test('HTTP: 客户端提供的文件名被忽略，只使用固定文件名', async () => {
  const root = tmpRoot();
  newJob(root);
  await withServer(root, async (post) => {
    const r = await post(ID, ONE_BLOCK(), {
      headers: { 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="../../evil.png"' },
      query: '?filename=../../evil.png&name=evil',
    });
    assert.equal(r.status, 200);
  });
  assert.deepEqual(fs.readdirSync(jobDir(root)).sort(), ['candidate.svg', 'job.json', 'mask.png']);
  assert.deepEqual(fs.readdirSync(root), ['jobs']);
});

// ---- 解码失败与状态 ----

test('HTTP: PNG 签名正确但内容损坏 → 400，任务状态不变，保留 mask.rejected.png', async () => {
  const root = tmpRoot();
  newJob(root);
  const before = readJob(ID, root);
  const broken = Buffer.concat([SIG, Buffer.from('this is not a valid png chunk stream')]);
  const truncated = ONE_BLOCK().subarray(0, 60);
  await withServer(root, async (post) => {
    for (const body of [broken, truncated]) {
      const r = await post(ID, body);
      assert.equal(r.status, 400);
      assert.match(r.json.error, /Could not decode the PNG/);
      assert.deepEqual(readJob(ID, root), before);
      assert.deepEqual(fs.readFileSync(path.join(jobDir(root), MASK_REJECTED_FILE)), body);
      assert.equal(fs.existsSync(path.join(jobDir(root), MASK_FILE)), false);
      assert.equal(fs.existsSync(path.join(jobDir(root), CANDIDATE_FILE)), false);
    }
  });
});

test('HTTP: 已有有效结果的任务收到损坏的重传时，旧的 mask.png / candidate.svg / 状态保持不变', async () => {
  const root = tmpRoot();
  newJob(root, { expectedParts: 2 });
  const good = TWO_BLOCKS();
  await withServer(root, async (post) => {
    assert.equal((await post(ID, good)).json.job.status, 'ready');
  });
  // ready 之后不能再覆盖
  await withServer(root, async (post) => {
    const r = await post(ID, ONE_BLOCK());
    assert.equal(r.status, 409);
  });
  assert.deepEqual(fs.readFileSync(path.join(jobDir(root), MASK_FILE)), good);

  // needs_review 的任务收到损坏的重传：旧结果保留
  const root2 = tmpRoot();
  newJob(root2, { expectedParts: 1 });
  await withServer(root2, async (post) => {
    const first = await post(ID, TWO_BLOCKS());
    assert.equal(first.json.job.status, 'needs_review');
    const svgBefore = fs.readFileSync(path.join(jobDir(root2), CANDIDATE_FILE), 'utf-8');
    const bad = await post(ID, Buffer.concat([SIG, Buffer.from('garbage')]));
    assert.equal(bad.status, 400);
    assert.deepEqual(readJob(ID, root2), first.json.job);
    assert.equal(fs.readFileSync(path.join(jobDir(root2), CANDIDATE_FILE), 'utf-8'), svgBefore);
  });
});

test('状态流转：上传后任务记录携带 maskedAt / vectorizedAt，其余原有字段保持不变', async () => {
  const root = tmpRoot();
  const created = newJob(root);
  await withServer(root, async (post) => {
    const { json } = await post(ID, ONE_BLOCK());
    const { status, maskColor, maskTolerance, maskSize, maskedAt, vectorizedAt, detectedParts, ...rest } = json.job;
    const { status: _created, ...createdRest } = created;
    assert.deepEqual(rest, createdRest);
    assert.equal(status, 'ready');
    assert.equal(maskedAt, T.toISOString());
    assert.equal(vectorizedAt, T.toISOString());
    assert.equal(detectedParts, 1);
  });
});

test('HTTP: 方法限制由路由层负责；handler 对 status=ready 的任务返回 409，不读取请求体', async () => {
  const root = tmpRoot();
  const job = newJob(root);
  writeJob({ ...job, status: 'ready' }, root);
  await withServer(root, async (post) => {
    const r = await post(ID, ONE_BLOCK());
    assert.equal(r.status, 409);
    assert.match(r.json.error, /already ready/);
  });
  assert.deepEqual(fs.readdirSync(jobDir(root)), ['job.json']);
});
