#!/usr/bin/env node
/**
 * 资产契约校验脚本（动态校验，支持自由增删骨骼/脏腑，并校验 morph.json 拓扑同构性）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPathCoords } from './build-morph-targets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../packages/body-atlas-assets');

const LAYER_NAMES = ['skin', 'flesh', 'skeleton', 'organs', 'orifices'];

let errors = 0;
function fail(msg) {
  console.error(`[FAIL] ${msg}`);
  errors++;
}

function checkNoBadNumbers(str, label) {
  if (/\b(NaN|Infinity|undefined)\b/.test(str)) {
    fail(`${label} 包含非法数值 (NaN / Infinity / undefined)`);
  }
}

function checkDeltaArray(deltaArr, basePathD, label, quantizeScale = 1.0, { mustBeZero = false } = {}) {
  if (deltaArr === null || deltaArr === undefined) {
    return;
  }
  const baseCount = extractPathCoords(basePathD).length;
  if (!Array.isArray(deltaArr)) {
    fail(`${label} 非数组`);
    return;
  }
  if (deltaArr.length !== baseCount) {
    fail(`${label} 拓扑不同构: 增量长度 ${deltaArr.length} !== 基准坐标数 ${baseCount}`);
    return;
  }
  for (let i = 0; i < deltaArr.length; i++) {
    const raw = deltaArr[i];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      fail(`${label}[${i}] 包含非法数值: ${raw}`);
      return;
    }
    const v = raw * quantizeScale;
    if (Math.abs(v) > 220) {
      fail(`${label}[${i}] 存在异常飞点增量: ${v}`);
      return;
    }
    if (mustBeZero && v !== 0) {
      fail(`${label}[${i}] 违反骨骼不随体脂形变约束: ${v}`);
      return;
    }
  }
}

function checkAnchorObj(obj, label) {
  if (!obj || !Number.isFinite(obj.dx) || !Number.isFinite(obj.dy)) {
    fail(`${label} dx/dy 无效`);
    return;
  }
  const sx = obj.sx ?? obj.scale;
  const sy = obj.sy ?? obj.scale;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
    fail(`${label} sx/sy/scale 无效`);
  }
}

function main() {
  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fail('找不到 manifest.json，请先运行 npm run build:assets');
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

  const defsPath = path.join(OUT_DIR, manifest.shared.defs.path);
  if (!fs.existsSync(defsPath)) {
    fail(`缺失共享 defs 文件: ${defsPath}`);
  } else {
    const defsTxt = fs.readFileSync(defsPath, 'utf-8');
    if (!defsTxt.includes('<defs>') || !defsTxt.includes('</defs>')) {
      fail('shared/defs.svg 缺少合法的 <defs> 标签');
    }
  }

  for (const gender of manifest.genders) {
    const layers = manifest.assets[gender];
    if (!layers) {
      fail(`manifest 缺少性别节点: ${gender}`);
      continue;
    }

    const baseFile = path.join(OUT_DIR, layers.base.path);
    const base = JSON.parse(fs.readFileSync(baseFile, 'utf-8'));
    if (!base.outerD || base.outerD.length < 100) fail(`${gender}/base.json outerD 为空或过短`);

    const loaded = { base };

    for (const layerName of LAYER_NAMES) {
      const entry = layers[layerName];
      if (!entry) {
        fail(`${gender} 缺少图层: ${layerName}`);
        continue;
      }
      const data = JSON.parse(fs.readFileSync(path.join(OUT_DIR, entry.path), 'utf-8'));
      loaded[layerName] = data;
      const partIds = Object.keys(data.parts || {});
      if (partIds.length === 0) {
        fail(`${gender}/${layerName} 没有任何部位数据`);
      }

      for (const [pid, part] of Object.entries(data.parts || {})) {
        if (typeof part.cx !== 'number' || typeof part.cy !== 'number' || Number.isNaN(part.cx) || Number.isNaN(part.cy)) {
          fail(`${gender}/${layerName}.${pid} 质心坐标无效`);
        }
        if (layerName === 'organs') {
          if (!part.svg || !part.svg.includes('<g') || !part.svg.includes('</g>')) {
            fail(`${gender}/organs.${pid} SVG 片段异常`);
          }
          checkNoBadNumbers(part.transform, `${gender}/organs.${pid}.transform`);
        } else if (layerName === 'skeleton') {
          if (!part.fillD || !part.inkD) fail(`${gender}/skeleton.${pid} 缺少 fillD 或 inkD`);
          checkNoBadNumbers(part.fillD, `${gender}/skeleton.${pid}.fillD`);
        } else if (layerName === 'orifices') {
          if (!part.hitD) fail(`${gender}/orifices.${pid} 缺少 hitD`);
          checkNoBadNumbers(part.hitD, `${gender}/orifices.${pid}.hitD`);
        } else {
          if (!part.d || part.d.length < 5) fail(`${gender}/${layerName}.${pid} 路径 d 为空`);
          checkNoBadNumbers(part.d, `${gender}/${layerName}.${pid}.d`);
        }
      }
    }

    if (layers.morph) {
      const morphPath = path.join(OUT_DIR, layers.morph.path);
      if (!fs.existsSync(morphPath)) {
        fail(`${gender} 缺失 morph 文件: ${morphPath}`);
      } else {
        const morph = JSON.parse(fs.readFileSync(morphPath, 'utf-8'));
        const qScale = morph.quantizeScale ?? 1.0;
        for (const [tKey, tData] of Object.entries(morph.targets || {})) {
          const isWeight = tKey.startsWith('weight_') || tKey.startsWith('muscleTone_');
          checkDeltaArray(tData.base?.outerD, loaded.base.outerD, `${gender}/morph.${tKey}.base.outerD`, qScale);
          checkDeltaArray(tData.base?.limbD, loaded.base.limbD, `${gender}/morph.${tKey}.base.limbD`, qScale);
          checkDeltaArray(tData.base?.torsoD, loaded.base.torsoD, `${gender}/morph.${tKey}.base.torsoD`, qScale);

          for (const pid of loaded.skin.partOrder) {
            checkDeltaArray(tData.skin?.[pid], loaded.skin.parts[pid].d, `${gender}/morph.${tKey}.skin.${pid}`, qScale);
          }
          for (let si = 0; si < (loaded.skin.seams || []).length; si++) {
            checkDeltaArray(tData.skinSeams?.[si], loaded.skin.seams[si], `${gender}/morph.${tKey}.skinSeams[${si}]`, qScale);
          }
          for (const pid of loaded.flesh.partOrder) {
            checkDeltaArray(tData.flesh?.[pid], loaded.flesh.parts[pid].d, `${gender}/morph.${tKey}.flesh.${pid}`, qScale);
          }
          if (isWeight) {
            if (tData.skeleton !== null && tData.skeleton !== undefined) {
              for (const pid of loaded.skeleton.partOrder) {
                const b = loaded.skeleton.parts[pid];
                checkDeltaArray(tData.skeleton?.[pid]?.fillD, b.fillD, `${gender}/morph.${tKey}.skeleton.${pid}.fillD`, qScale, { mustBeZero: true });
                checkDeltaArray(tData.skeleton?.[pid]?.inkD, b.inkD, `${gender}/morph.${tKey}.skeleton.${pid}.inkD`, qScale, { mustBeZero: true });
              }
            }
          } else {
            for (const pid of loaded.skeleton.partOrder) {
              const b = loaded.skeleton.parts[pid];
              checkDeltaArray(tData.skeleton?.[pid]?.fillD, b.fillD, `${gender}/morph.${tKey}.skeleton.${pid}.fillD`, qScale);
              checkDeltaArray(tData.skeleton?.[pid]?.inkD, b.inkD, `${gender}/morph.${tKey}.skeleton.${pid}.inkD`, qScale);
            }
          }
          for (const oid of loaded.organs.zOrder) {
            checkAnchorObj(tData.organAnchors?.[oid], `${gender}/morph.${tKey}.organAnchors.${oid}`);
          }
          checkAnchorObj(tData.orificeOffset, `${gender}/morph.${tKey}.orificeOffset`);
        }
      }
    }
  }

  if (errors > 0) {
    console.error(`\n[validate:assets] 校验失败，共发现 ${errors} 处问题。`);
    process.exit(1);
  }
  console.log('[validate:assets] 全部资产契约与体型基型拓扑校验通过（无空路径、无 NaN、无飞点、骨骼严守不随体脂约束）。');
}

main();
