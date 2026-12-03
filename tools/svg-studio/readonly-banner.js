// 托管在 GitHub Pages 等纯静态环境时没有 /api，给出只读提示。
async function detectReadOnly() {
  try {
    const res = await fetch('/api/versions?target=skeleton');
    await res.json();
    return false;
  } catch {
    return true;
  }
}
if (await detectReadOnly()) {
  const bar = document.createElement('div');
  bar.id = 'readonly-banner';
  bar.textContent = 'Read-only demo: saving and AI generation need the local server. Run "node scripts/dev-server.mjs" and open this page from localhost.';
  bar.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:9999;max-width:90vw;padding:8px 14px;border-radius:8px;background:#1f2937;color:#fde68a;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer';
  bar.title = 'Click to dismiss';
  bar.addEventListener('click', () => bar.remove());
  document.body.append(bar);
}