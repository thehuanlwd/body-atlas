#!/usr/bin/env node
/**
 * 零依赖本地开发与资产保存服务器
 *
 * 支持：
 * - POST /api/save-align   ：保存对齐参数，若附带 bakedGeometry 则自动备份原几何后烘焙写回 assets-src/，并触发 build-assets + validate-assets
 * - GET  /api/versions     ：列出历史版本快照
 * - GET  /api/version-file ：读取历史版本快照
 * - POST /api/jobs         ：创建 AI 资产生成任务（JSON，最大 16KB，见 scripts/lib/jobs.mjs）
 * - POST /api/jobs/:id/mask：上传颜色标记掩膜（原始 PNG，最大 5MB），可选 ?color=%23rrggbb&tolerance=0-255，生成候选 SVG
 * - GET  /api/jobs/:id     ：查询任务状态与候选 SVG 文本（candidateSvg，不存在时为 null）
 * - GET  /api/jobs/:id/candidate.svg：直接返回候选 SVG（image/svg+xml），供 <img> 预览
 * - POST /api/jobs/:id/align：保存候选部件的预览对齐参数（JSON，最大 4KB）到 assets-src/jobs/<id>/align.json，
 *                              按性别分别保存；GET /api/jobs/:id 的 job.align 会带回已保存的值
 * - POST /api/jobs/:id/publish：发布 ready 任务（无需请求体）：写版本快照与 assets-src/layers 源文件，运行 build + validate；
 *                              失败则回滚并返回原因（422/504），同一时间只允许一个发布（并发 409）
 * - GET  /api/parts/:layer/:partId/versions               ：部件版本列表（assets-src/versions，最新在前；与上面的 /api/versions 无关）
 * - GET  /api/parts/:layer/:partId/versions/:version.svg  ：读取某个版本的 SVG（image/svg+xml，供 <img> 预览）
 * - POST /api/parts/:layer/:partId/rollback               ：JSON { version }（最大 1KB），以该版本内容创建新版本；不删除历史，
 *                                                          不写 assets-src/layers，也不触发构建（需要生效请走发布流程）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  handleCreateJobRequest,
  handleMaskUploadRequest,
  handleGetJobRequest,
  handleGetCandidateSvgRequest,
} from './lib/jobs.mjs';
import { handlePublishJobRequest } from './lib/build.mjs';
import { handleSaveAlignRequest } from './lib/align.mjs';
import {
  handleListVersionsRequest,
  handleGetVersionSvgRequest,
  handleRollbackRequest,
  SVG_RESPONSE_HEADERS,
} from './lib/versions.api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 5173);

const ALIGN_DIR = path.join(ROOT, 'assets-src/align');
const VERSIONS_DIR = path.join(ALIGN_DIR, 'versions');

const TARGET_FILES = {
  skeleton: 'skeleton_align_params.json',
  organs: 'organ_align_params.json',
  muscle: 'muscle_align_params_final.json',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function runAssetBuild() {
  const t0 = Date.now();
  const out1 = execFileSync(process.execPath, [path.join(ROOT, 'pipeline/build-assets.mjs')], {
    cwd: ROOT,
    encoding: 'utf-8',
  });
  const out2 = execFileSync(process.execPath, [path.join(ROOT, 'pipeline/validate-assets.mjs')], {
    cwd: ROOT,
    encoding: 'utf-8',
  });
  return { elapsedMs: Date.now() - t0, log: (out1 + '\n' + out2).trim() };
}

function makeTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function sanitizeTag(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_')
    .slice(0, 40);
}

/**
 * 将编辑器中烘焙变形后的几何写回 assets-src/，写回前自动在 versions/ 中留存原几何备份
 */
function writeBakedGeometry(target, bakedGeometry) {
  if (!bakedGeometry || typeof bakedGeometry !== 'object') return [];
  const written = [];
  const ts = makeTimestamp();
  fs.mkdirSync(VERSIONS_DIR, { recursive: true });

  if (target === 'skeleton') {
    for (const gender of ['male', 'female']) {
      const updates = bakedGeometry[gender];
      if (!updates || !Object.keys(updates).length) continue;
      const srcPath = path.join(ROOT, `assets-src/layers/skeleton/${gender}.json`);
      if (!fs.existsSync(srcPath)) continue;
      const origRaw = fs.readFileSync(srcPath, 'utf-8');
      const json = JSON.parse(origRaw);
      let changed = false;
      for (const [bid, patch] of Object.entries(updates)) {
        if (!json.bones[bid]) continue;
        if (patch.fillD && patch.fillD !== json.bones[bid].fillD) {
          json.bones[bid].fillD = patch.fillD;
          changed = true;
        }
        if (patch.inkD && patch.inkD !== json.bones[bid].inkD) {
          json.bones[bid].inkD = patch.inkD;
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(path.join(VERSIONS_DIR, `skeleton_geom_${gender}_bak_${ts}.json`), origRaw, 'utf-8');
        fs.writeFileSync(srcPath, JSON.stringify(json, null, 2) + '\n', 'utf-8');
        written.push(`assets-src/layers/skeleton/${gender}.json`);
      }
    }
  } else if (target === 'organs') {
    const organUpdates = bakedGeometry.organs || {};
    const metaPath = path.join(ROOT, 'assets-src/layers/organs/meta.json');
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf-8')) : { organs: {} };
    for (const [oid, svgInner] of Object.entries(organUpdates)) {
      const svgPath = path.join(ROOT, `assets-src/layers/organs/${oid}.svg`);
      if (!fs.existsSync(svgPath) || !svgInner) continue;
      const origRaw = fs.readFileSync(svgPath, 'utf-8');
      const m = meta.organs[oid] || { vbW: 280, vbH: 280, gender: 'both' };
      const nextSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.vbW} ${m.vbH}" data-organ-id="${oid}" data-gender="${m.gender}">\n${svgInner}\n</svg>\n`;
      if (nextSvg.trim() !== origRaw.trim()) {
        fs.writeFileSync(path.join(VERSIONS_DIR, `organ_geom_${oid}_bak_${ts}.svg`), origRaw, 'utf-8');
        fs.writeFileSync(svgPath, nextSvg, 'utf-8');
        written.push(`assets-src/layers/organs/${oid}.svg`);
      }
    }
  }
  return written;
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/api/versions') {
    const target = urlObj.searchParams.get('target') || '';
    if (!TARGET_FILES[target]) return sendJson(res, 400, { ok: false, error: `未知 target: ${target}` });
    fs.mkdirSync(VERSIONS_DIR, { recursive: true });
    const prefix = `${target}_`;
    const files = fs
      .readdirSync(VERSIONS_DIR)
      .filter((fn) => fn.startsWith(prefix) && !fn.includes('_geom_') && fn.endsWith('.json'))
      .map((fn) => {
        const st = fs.statSync(path.join(VERSIONS_DIR, fn));
        return { name: fn, size: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
    return sendJson(res, 200, { ok: true, target, currentFile: TARGET_FILES[target], versions: files });
  }

  if (req.method === 'GET' && pathname === '/api/version-file') {
    const name = path.basename(urlObj.searchParams.get('name') || '');
    const full = path.join(VERSIONS_DIR, name);
    if (!name.endsWith('.json') || !fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: '版本文件不存在' });
    return sendJson(res, 200, { ok: true, name, data: JSON.parse(fs.readFileSync(full, 'utf-8')) });
  }

  // /api/parts/:layer/:partId/versions[/:version.svg]、/rollback：路径段取未解码值，由 versions.mjs 的校验函数严格校验。
  // 与上面旧的 /api/versions（对齐参数备份）无关。
  const versionsMatch = /^\/api\/parts\/([^/]+)\/([^/]+)\/versions$/.exec(pathname);
  if (versionsMatch) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = handleListVersionsRequest(versionsMatch[1], versionsMatch[2], { root: path.join(ROOT, 'assets-src') });
    return sendJson(res, status, body);
  }

  const versionSvgMatch = /^\/api\/parts\/([^/]+)\/([^/]+)\/versions\/([^/]+)\.svg$/.exec(pathname);
  if (versionSvgMatch) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const result = handleGetVersionSvgRequest(versionSvgMatch[1], versionSvgMatch[2], versionSvgMatch[3], {
      root: path.join(ROOT, 'assets-src'),
    });
    if (result.svg === undefined) return sendJson(res, result.status, result.body);
    res.writeHead(200, SVG_RESPONSE_HEADERS);
    return res.end(result.svg);
  }

  const rollbackMatch = /^\/api\/parts\/([^/]+)\/([^/]+)\/rollback$/.exec(pathname);
  if (rollbackMatch) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = await handleRollbackRequest(req, rollbackMatch[1], rollbackMatch[2], {
      root: path.join(ROOT, 'assets-src'),
    });
    return sendJson(res, status, body);
  }

  if (pathname === '/api/jobs') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = await handleCreateJobRequest(req, { root: path.join(ROOT, 'assets-src') });
    return sendJson(res, status, body);
  }

  // /api/jobs/:id/mask：:id 取未解码的路径段，由 validateJobId 严格校验
  const maskMatch = /^\/api\/jobs\/([^/]+)\/mask$/.exec(pathname);
  if (maskMatch) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = await handleMaskUploadRequest(req, maskMatch[1], {
      root: path.join(ROOT, 'assets-src'),
      query: urlObj.searchParams,
    });
    return sendJson(res, status, body);
  }

  // /api/jobs/:id/candidate.svg：只读固定文件名，供 <img> 预览
  const candidateMatch = /^\/api\/jobs\/([^/]+)\/candidate\.svg$/.exec(pathname);
  if (candidateMatch) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const result = handleGetCandidateSvgRequest(candidateMatch[1], { root: path.join(ROOT, 'assets-src') });
    if (result.svg === undefined) return sendJson(res, result.status, result.body);
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    return res.end(result.svg);
  }

  // /api/jobs/:id/align：保存候选部件的预览对齐参数到任务目录的 align.json（不写构建源数据）
  const alignMatch = /^\/api\/jobs\/([^/]+)\/align$/.exec(pathname);
  if (alignMatch) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = await handleSaveAlignRequest(req, alignMatch[1], { root: path.join(ROOT, 'assets-src') });
    return sendJson(res, status, body);
  }

  // /api/jobs/:id/publish：无需请求体；入库后运行 build + validate，失败则回滚并返回原因
  const publishMatch = /^\/api\/jobs\/([^/]+)\/publish$/.exec(pathname);
  if (publishMatch) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = await handlePublishJobRequest(req, publishMatch[1], {
      root: path.join(ROOT, 'assets-src'),
      repoRoot: ROOT,
    });
    return sendJson(res, status, body);
  }

  // /api/jobs/:id：:id 取未解码的路径段，由 validateJobId 严格校验
  const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (jobMatch) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }
    const { status, body } = handleGetJobRequest(jobMatch[1], { root: path.join(ROOT, 'assets-src') });
    return sendJson(res, status, body);
  }

  if (req.method === 'POST' && pathname === '/api/save-align') {
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw);
      const { target, mode = 'overwrite', versionName = '', applyAsCurrent = false, data, bakedGeometry = null } = body;
      if (!TARGET_FILES[target]) return sendJson(res, 400, { ok: false, error: `不支持的 target: ${target}` });
      if (!data || typeof data !== 'object') return sendJson(res, 400, { ok: false, error: '缺少有效的参数 data' });

      fs.mkdirSync(ALIGN_DIR, { recursive: true });
      fs.mkdirSync(VERSIONS_DIR, { recursive: true });
      const pretty = JSON.stringify(data, null, 2) + '\n';

      let savedVersionPath = null;
      let savedCurrentPath = null;
      let bakedPaths = [];
      let buildResult = null;

      if (mode === 'version') {
        const tag = sanitizeTag(versionName) || 'v';
        const verFile = `${target}_${tag}_${makeTimestamp()}.json`;
        fs.writeFileSync(path.join(VERSIONS_DIR, verFile), pretty, 'utf-8');
        savedVersionPath = `assets-src/align/versions/${verFile}`;

        if (applyAsCurrent) {
          fs.writeFileSync(path.join(ALIGN_DIR, TARGET_FILES[target]), pretty, 'utf-8');
          savedCurrentPath = `assets-src/align/${TARGET_FILES[target]}`;
          bakedPaths = writeBakedGeometry(target, bakedGeometry);
          buildResult = runAssetBuild();
        }
      } else {
        fs.writeFileSync(path.join(ALIGN_DIR, TARGET_FILES[target]), pretty, 'utf-8');
        savedCurrentPath = `assets-src/align/${TARGET_FILES[target]}`;
        bakedPaths = writeBakedGeometry(target, bakedGeometry);
        buildResult = runAssetBuild();
      }

      return sendJson(res, 200, {
        ok: true,
        target,
        mode,
        savedCurrentPath,
        savedVersionPath,
        bakedPaths,
        build: buildResult,
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
  }

  return sendJson(res, 404, { ok: false, error: 'Unknown API endpoint' });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  let urlPath;
  try {
    urlPath = decodeURIComponent(urlObj.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (urlPath.startsWith('/api/')) return handleApi(req, res, urlObj);

  if (urlPath === '/' || urlPath === '') {
    res.writeHead(302, { Location: '/apps/demo/' });
    res.end();
    return;
  }

  let filePath = path.resolve(ROOT, '.' + urlPath);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Not found: ${urlPath}`);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n[body-atlas] 本地开发与资产构建服务已启动：`);
  console.log(`  演示页：       http://127.0.0.1:${PORT}/apps/demo/`);
  console.log(`  统一编辑器：   http://127.0.0.1:${PORT}/tools/svg-studio/\n`);
});
