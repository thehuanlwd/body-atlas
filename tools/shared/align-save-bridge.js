/**
 * 通用对齐工具保存悬浮条（供脏腑工作台、肌肉编辑器一键接入本地自动构建工作流）
 * 用法：在编辑器 HTML 底部引入 <script src="../shared/align-save-bridge.js" data-target="organs"></script>
 * 并在页面提供 window.__getAlignPayload() 函数返回当前参数对象即可。
 */
(function () {
  const scriptEl = document.currentScript;
  const target = scriptEl?.dataset?.target || '';
  if (!target) return;

  const bar = document.createElement('div');
  bar.style.cssText = [
    'position:fixed',
    'right:14px',
    'bottom:14px',
    'z-index:9999',
    'display:flex',
    'align-items:center',
    'gap:8px',
    'padding:8px 10px',
    'background:rgba(44,40,37,0.94)',
    'color:#FAF6EB',
    'border:1px solid #686056',
    'border-radius:10px',
    'box-shadow:0 6px 20px rgba(0,0,0,0.22)',
    'font:12px/1.4 "Noto Sans SC",system-ui,sans-serif',
  ].join(';');

  bar.innerHTML = `
    <span style="opacity:0.85;">直连构建</span>
    <input id="ba-ver-tag" placeholder="版本名(可选)" style="width:105px;padding:4px 6px;border-radius:6px;border:1px solid #686056;background:#FAF6EB;color:#2C2825;font-size:12px;" />
    <button id="ba-btn-overwrite" style="padding:5px 10px;border-radius:6px;border:0;background:#B83C33;color:#FAF6EB;font-weight:600;cursor:pointer;">覆盖当前并构建</button>
    <button id="ba-btn-version" style="padding:5px 10px;border-radius:6px;border:1px solid #C8BDA5;background:#3E3934;color:#FAF6EB;cursor:pointer;">另存新版本</button>
    <span id="ba-save-msg" style="max-width:220px;font-size:11px;color:#E7D5AE;"></span>
  `;
  document.body.appendChild(bar);

  const msgEl = bar.querySelector('#ba-save-msg');
  const tagEl = bar.querySelector('#ba-ver-tag');

  async function save(mode) {
    if (typeof window.__getAlignPayload !== 'function') {
      msgEl.textContent = '未检测到导出接口';
      return;
    }
    msgEl.textContent = '保存并构建中...';
    try {
      const data = window.__getAlignPayload();
      const res = await fetch('/api/save-align', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          mode,
          versionName: tagEl.value.trim(),
          applyAsCurrent: mode === 'overwrite',
          data,
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '失败');
      msgEl.textContent =
        mode === 'overwrite'
          ? `已覆盖并构建 (${json.build?.elapsedMs ?? 0}ms)`
          : `已存新版本: ${json.savedVersionPath.split('/').pop()}`;
    } catch (e) {
      msgEl.textContent = '保存失败: ' + e.message;
    }
  }

  bar.querySelector('#ba-btn-overwrite').addEventListener('click', () => save('overwrite'));
  bar.querySelector('#ba-btn-version').addEventListener('click', () => save('version'));
})();
