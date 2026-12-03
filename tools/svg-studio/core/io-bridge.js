/**
 * SVG Studio Core — 统一本地保存（含烘焙几何写回）、版本快照与导出
 */

const OFFLINE_MSG = 'This action needs the local dev server (node scripts/dev-server.mjs). The hosted demo is read-only.';
async function readJson(res) {
  try {
    return await res.json();
  } catch {
    throw new Error(OFFLINE_MSG);
  }
}
export async function listVersions(target) {
  const res = await fetch(`/api/versions?target=${encodeURIComponent(target)}`);
  const json = await readJson(res);
  if (!json.ok) throw new Error(json.error || '无法读取版本列表');
  return json.versions || [];
}

export async function loadVersionFile(name) {
  const res = await fetch(`/api/version-file?name=${encodeURIComponent(name)}`);
  const json = await readJson(res);
  if (!json.ok) throw new Error(json.error || '无法读取版本文件');
  return json.data;
}

export async function saveAlignParams({ target, mode, versionName = '', applyAsCurrent = false, data, bakedGeometry = null }) {
  const res = await fetch('/api/save-align', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, mode, versionName, applyAsCurrent, data, bakedGeometry }),
  });
  const json = await readJson(res);
  if (!json.ok) throw new Error(json.error || '保存失败');
  return json;
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
