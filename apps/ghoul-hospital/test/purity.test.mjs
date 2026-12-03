// 纯度扫描：src/logic/*.js 不得引用浏览器全局对象或非确定性来源，且所有 import 均为相对路径。
// 对应 .kiro/specs/clocktower-lab-game/tasks.md 任务 9.16（需求 1.1、7.7、15.5、25.1）。
// 运行：node --test apps/ghoul-hospital/test/purity.test.mjs
//
// 扫描规则：
// - 注释（// 与块注释）先剥离，剥离处以空格占位，行号与原文件一致。
// - 字符串、模板字面量（含 ${} 内的代码）与正则字面量原样保留。其中出现的禁用标识符同样视为违规。
// - 禁用标识符按词边界匹配；Math.random 作为整体匹配。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
// 以测试文件所在目录为基准解析，不依赖 process.cwd()。
const LOGIC_DIR = path.resolve(TEST_DIR, '..', 'src', 'logic');

const FORBIDDEN = [
  'document',
  'window',
  'fetch',
  'localStorage',
  'sessionStorage',
  'Math.random',
  'performance',
  'XMLHttpRequest',
  'navigator',
  'requestAnimationFrame',
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FORBIDDEN_RES = FORBIDDEN.map((id) => ({
  id,
  re: new RegExp(`\\b${escapeRe(id)}\\b`, 'g'),
}));

// 正则字面量只能出现在这些符号或关键字之后，否则斜杠是除号。
const REGEX_PREFIX_CHARS = /[(,=:[!&|?{};+\-*%<>~^]/;
const REGEX_PREFIX_WORDS = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

function regexAllowedAfter(out) {
  const tail = out.slice(-40).join('').replace(/\s+$/, '');
  if (tail === '') return true;
  if (REGEX_PREFIX_CHARS.test(tail.slice(-1))) return true;
  return REGEX_PREFIX_WORDS.test(tail);
}

/**
 * 剥离注释，返回与原文等长的文本：注释字符替换为空格，换行保留。
 * 状态：code、sq（单引号串）、dq（双引号串）、tpl（模板串）、line（行注释）、block（块注释）、re（正则字面量）。
 * 单双引号串与正则在行尾强制结束，避免误判的引号吞掉后续代码。
 */
function stripComments(src) {
  const out = [];
  const stack = [{ mode: 'code', braces: 0, tplExpr: false }];
  let i = 0;
  while (i < src.length) {
    const top = stack[stack.length - 1];
    const ch = src[i];
    const next = src[i + 1];
    if (top.mode === 'line') {
      if (ch === '\n') {
        stack.pop();
        out.push('\n');
      } else {
        out.push(' ');
      }
      i += 1;
    } else if (top.mode === 'block') {
      if (ch === '*' && next === '/') {
        stack.pop();
        out.push('  ');
        i += 2;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
        i += 1;
      }
    } else if (top.mode === 'sq' || top.mode === 'dq') {
      if (ch === '\\') {
        out.push(src.slice(i, i + 2));
        i += 2;
      } else {
        const quote = top.mode === 'sq' ? "'" : '"';
        if (ch === quote || ch === '\n') stack.pop();
        out.push(ch);
        i += 1;
      }
    } else if (top.mode === 'tpl') {
      if (ch === '\\') {
        out.push(src.slice(i, i + 2));
        i += 2;
      } else if (ch === '`') {
        stack.pop();
        out.push(ch);
        i += 1;
      } else if (ch === '$' && next === '{') {
        stack.push({ mode: 'code', braces: 0, tplExpr: true });
        out.push('${');
        i += 2;
      } else {
        out.push(ch);
        i += 1;
      }
    } else if (top.mode === 're') {
      if (ch === '\\') {
        out.push(src.slice(i, i + 2));
        i += 2;
      } else {
        if (ch === '[') top.inClass = true;
        else if (ch === ']') top.inClass = false;
        else if ((ch === '/' && !top.inClass) || ch === '\n') stack.pop();
        out.push(ch);
        i += 1;
      }
    } else if (ch === '/' && next === '/') {
      stack.push({ mode: 'line' });
      out.push('  ');
      i += 2;
    } else if (ch === '/' && next === '*') {
      stack.push({ mode: 'block' });
      out.push('  ');
      i += 2;
    } else if (ch === '/' && regexAllowedAfter(out)) {
      stack.push({ mode: 're', inClass: false });
      out.push(ch);
      i += 1;
    } else {
      if (ch === "'") stack.push({ mode: 'sq' });
      else if (ch === '"') stack.push({ mode: 'dq' });
      else if (ch === '`') stack.push({ mode: 'tpl' });
      else if (ch === '{') top.braces += 1;
      else if (ch === '}') {
        // 模板 ${} 表达式在闭合花括号处回到模板串。
        if (top.tplExpr && top.braces === 0) stack.pop();
        else top.braces -= 1;
      }
      out.push(ch);
      i += 1;
    }
  }
  return out.join('');
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

function findForbidden(code) {
  const hits = [];
  for (const { id, re } of FORBIDDEN_RES) {
    for (const m of code.matchAll(re)) hits.push({ id, index: m.index });
  }
  return hits.sort((a, b) => a.index - b.index);
}

// import ... from '...'、export ... from '...'：语句需从行首开始；块内不跨分号或圆括号，
// 这样 import('...') 动态调用不会被静态规则误接到后面的 from 子句上。
const STATIC_IMPORT_RE = /^[ \t]*(?:import|export)\b[^;()]*?\bfrom\s*(['"])([^'"\n]+)\1/gm;
// import '...'（无绑定的副作用导入）。
const SIDE_EFFECT_IMPORT_RE = /^[ \t]*import\s*(['"])([^'"\n]+)\1/gm;
// import(...)：参数必须是字符串字面量，否则无法静态确认来源，按违规处理。
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*([^)]*?)\s*\)/g;
const STRING_LITERAL_RE = /^(['"])([^'"\n]+)\1$/;

function collectImports(code) {
  const found = [];
  for (const m of code.matchAll(STATIC_IMPORT_RE)) {
    found.push({ value: m[2], line: lineOf(code, m.index) });
  }
  for (const m of code.matchAll(SIDE_EFFECT_IMPORT_RE)) {
    found.push({ value: m[2], line: lineOf(code, m.index) });
  }
  for (const m of code.matchAll(DYNAMIC_IMPORT_RE)) {
    const literal = STRING_LITERAL_RE.exec(m[1]);
    found.push({ value: literal ? literal[2] : '(非字面量)', line: lineOf(code, m.index) });
  }
  return found;
}

const isRelativeSpecifier = (spec) => spec.startsWith('./') || spec.startsWith('../');

function listLogicFiles() {
  return fs
    .readdirSync(LOGIC_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.js'))
    .map((d) => d.name)
    .sort();
}

const FILES = listLogicFiles();

const readStripped = (name) =>
  stripComments(fs.readFileSync(path.join(LOGIC_DIR, name), 'utf8'));

test('扫描范围：src/logic 下至少有 1 个 .js 文件，并列出扫描到的文件名', (t) => {
  assert.ok(FILES.length >= 1, `未在 ${LOGIC_DIR} 找到 .js 文件，路径可能错误`);
  t.diagnostic(`扫描 ${FILES.length} 个文件：${FILES.join(', ')}`);
});

test('需求 1.1 / 7.7 / 15.5 / 25.1：代码与字符串中不出现 document、window、fetch 等禁用标识符（注释除外）', () => {
  const violations = [];
  for (const name of FILES) {
    const code = readStripped(name);
    for (const { id, index } of findForbidden(code)) {
      violations.push(`${name}:${lineOf(code, index)} 出现禁用标识符 ${id}`);
    }
  }
  assert.equal(violations.length, 0, `发现违规：\n${violations.join('\n')}`);
});

test('需求 1.1 / 25.1：每个 import 的来源都以 ./ 或 ../ 开头，不引入裸模块名', () => {
  const violations = [];
  let total = 0;
  for (const name of FILES) {
    const code = readStripped(name);
    for (const { value, line } of collectImports(code)) {
      total += 1;
      if (!isRelativeSpecifier(value)) {
        violations.push(`${name}:${line} import 来源 "${value}" 不是相对路径`);
      }
    }
  }
  // 防止扫描器失效时整条断言空转通过。logic 目录中应能找到大量 import。
  assert.ok(total > 0, '未扫描到任何 import 语句，扫描器可能失效');
  assert.equal(violations.length, 0, `发现违规：\n${violations.join('\n')}`);
});

test('扫描器自检：注释被剥离、字符串与模板表达式保留、正则不误判、行号与长度不变', () => {
  const src = [
    '// window',
    "const a = 'http://x'; /* fetch */ const b = `${Math.random()}`;",
    'const r = /"/; // document',
    "const s = 'performance';",
  ].join('\n');
  const stripped = stripComments(src);
  assert.equal(stripped.length, src.length);
  assert.equal(stripped.split('\n').length, src.split('\n').length);
  assert.deepEqual(
    findForbidden(stripped).map((h) => h.id),
    ['Math.random', 'performance'],
  );
});
