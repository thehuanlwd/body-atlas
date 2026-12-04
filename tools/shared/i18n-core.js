/**
 * Body Atlas 页面通用 i18n 引擎（中文 / English，零依赖）
 *
 * 页面源码里的界面文案保持中文，这里在 DOM 层把它们翻译成英文：
 *  - 文本节点与 title / placeholder / aria-label 属性由 MutationObserver 实时翻译；
 *  - 词典的键是中文原文。占位符：{0} 任意文本，{#0} 仅数字，{@0} 仅 ASCII 标识符，
 *    含占位符的键按模式匹配带变量的句子；
 *  - window.alert / confirm / prompt 同样翻译。
 * 语言选择优先级：?lang= > localStorage > 浏览器语言（zh* 为中文，其余为英文）。
 * 页面上放 <div id="lang-seg"><button data-lang="zh">中文</button><button data-lang="en">EN</button></div>
 * 即可得到切换按钮（激活项带 is-active 类）。同域名下各页面共享同一个语言选择。
 */
const STORAGE_KEY = 'body-atlas-lang';
const CJK = /[\u4e00-\u9fff]/;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
const ATTRS = ['title', 'placeholder', 'aria-label'];

export function detectLang() {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q === 'zh' || q === 'en') return q;
  } catch { /* 忽略 */ }
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch { /* 隐私模式下 localStorage 不可用 */ }
  const prefs = (typeof navigator !== 'undefined' && (navigator.languages?.length ? navigator.languages : [navigator.language])) || [];
  const first = String(prefs[0] || '').toLowerCase();
  return first.startsWith('zh') ? 'zh' : 'en';
}

function escapeRe(s) { return s.replace(/[.*+?^$()|[\]\\]/g, '\\$&'); }

export function setupI18n(dict) {
  const exact = new Map();
  const patterns = [];
  for (const [zh, en] of Object.entries(dict)) {
    if (!/\{[#@]?\d+\}/.test(zh)) { exact.set(zh, en); continue; }
    const parts = zh.split(/\{([#@]?)(\d+)\}/);
    let src = '';
    const order = [];
    for (let i = 0; i < parts.length; i += 3) {
      src += escapeRe(parts[i]).replace(/\s+/g, '\\s+');
      if (i + 2 < parts.length) {
        src += parts[i + 1] === '#' ? '(-?\\d+(?:\\.\\d+)?)' : parts[i + 1] === '@' ? '([\\w.\\-]+)' : '(.+?)';
        order.push(Number(parts[i + 2]));
      }
    }
    patterns.push({ re: new RegExp(`^${src}$`, 's'), order, en, weight: zh.replace(/\{[#@]?\d+\}/g, '').length });
  }
  patterns.sort((a, b) => b.weight - a.weight);

  let lang = detectLang();
  const missing = new Set();

  function translateCore(zh) {
    if (!CJK.test(zh)) return zh;
    const hit = exact.get(zh);
    if (hit !== undefined) return hit;
    for (const p of patterns) {
      const m = p.re.exec(zh);
      if (!m) continue;
      const args = [];
      p.order.forEach((idx, i) => { args[idx] = translate(m[i + 1]); });
      return p.en.replace(/\{(\d+)\}/g, (_, n) => args[Number(n)] ?? '');
    }
    return null;
  }

  /** 翻译一段文本：保留首尾空白，多行逐行翻译；找不到词条时原样返回并记录。 */
  function translate(text) {
    if (typeof text !== 'string' || !CJK.test(text)) return text;
    const whole = translateCore(text.trim());
    if (whole !== null) return text.replace(text.trim(), () => whole);
    if (text.includes('\n')) return text.split('\n').map((line) => translate(line)).join('\n');
    missing.add(text.trim());
    return text;
  }

  const textState = new WeakMap();
  const attrState = new WeakMap();

  function processText(node) {
    const parent = node.parentNode;
    if (!parent || SKIP_TAGS.has(parent.nodeName)) return;
    const cur = node.nodeValue;
    const st = textState.get(node);
    const zh = st && cur === st.shown ? st.zh : cur;
    if (!CJK.test(zh)) { if (st) textState.delete(node); return; }
    const shown = lang === 'en' ? translate(zh) : zh;
    if (shown !== cur) node.nodeValue = shown;
    textState.set(node, { zh, shown });
  }

  function processAttr(el, name) {
    const cur = el.getAttribute(name);
    if (cur === null) return;
    let map = attrState.get(el);
    const st = map?.get(name);
    const zh = st && cur === st.shown ? st.zh : cur;
    if (!CJK.test(zh)) { if (st) map.delete(name); return; }
    const shown = lang === 'en' ? translate(zh) : zh;
    if (shown !== cur) el.setAttribute(name, shown);
    if (!map) { map = new Map(); attrState.set(el, map); }
    map.set(name, { zh, shown });
  }

  function processTree(root) {
    if (root.nodeType === Node.TEXT_NODE) { processText(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) processText(n);
    const scope = root.nodeType === Node.DOCUMENT_NODE ? root.documentElement : root;
    const els = [scope, ...scope.querySelectorAll('[title],[placeholder],[aria-label]')];
    for (const el of els) for (const a of ATTRS) if (el.hasAttribute?.(a)) processAttr(el, a);
  }

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach((n) => processTree(n));
      else if (r.type === 'characterData') processText(r.target);
      else if (r.type === 'attributes') processAttr(r.target, r.attributeName);
    }
  });

  function syncLangUi() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    for (const b of document.querySelectorAll('#lang-seg button')) {
      const on = b.dataset.lang === lang;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  const getLang = () => lang;

  function setLang(next) {
    if (next !== 'zh' && next !== 'en') return;
    lang = next;
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* 忽略 */ }
    syncLangUi();
    processTree(document);
    window.dispatchEvent(new CustomEvent('body-atlas-lang-change', { detail: { lang } }));
  }

  for (const fn of ['alert', 'confirm', 'prompt']) {
    const original = window[fn];
    if (typeof original !== 'function') continue;
    window[fn] = (message, ...rest) => original.call(
      window,
      lang === 'en' ? translate(String(message ?? '')) : message,
      ...rest.map((x) => (typeof x === 'string' && lang === 'en' ? translate(x) : x)),
    );
  }

  function start() {
    syncLangUi();
    processTree(document);
    observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS,
    });
    document.getElementById('lang-seg')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-lang]');
      if (b) setLang(b.dataset.lang);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  const api = { getLang, setLang, translate, missing };
  window.__i18n = api;
  return api;
}
