import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePartName,
  validateJobId,
  validateCreateForm,
  validateMaskFile,
  validateMaskParams,
  hasPngSignature,
  maskUrl,
  candidateUrl,
  jobUrl,
  publishUrl,
  toJobViewModel,
  toCreateResult,
  toPublishResult,
  reviewText,
  truncateOutput,
  sanitizePathAttrs,
  extractSafePaths,
  MAX_MASK_BYTES,
  MAX_PATHS,
} from './job-panel.logic.mjs';

test('validatePartName: accepts valid ids and rejects bad ones', () => {
  assert.equal(validatePartName(' gan ').value, 'gan');
  assert.ok(validatePartName('xiao_chang-2').ok);
  assert.ok(validatePartName('a'.repeat(64)).ok);
  for (const bad of ['', '   ', 'Gan', 'a b', '../x', 'a/b', 'a'.repeat(65), '肝', null, undefined, 5]) {
    const r = validatePartName(bad);
    assert.equal(r.ok, false, `should reject ${String(bad)}`);
    assert.match(r.error, /[A-Za-z]/);
  }
});

test('validateCreateForm: builds the payload and reports field errors', () => {
  const ok = validateCreateForm({ name: 'gan', layer: 'organs', style: 'minimal', gender: 'both', expectedParts: '2' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, { name: 'gan', layer: 'organs', style: 'minimal', gender: 'both', expectedParts: 2 });

  const defaults = validateCreateForm({ name: 'gan', layer: 'muscle', style: 'realistic' });
  assert.equal(defaults.payload.gender, 'both');
  assert.equal(defaults.payload.expectedParts, 1);

  const bad = validateCreateForm({ name: 'Bad Name', layer: 'liver', style: 'x', gender: 'z', expectedParts: '0' });
  assert.equal(bad.ok, false);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['expectedParts', 'gender', 'layer', 'name', 'style']);

  assert.equal(validateCreateForm({ name: 'a', layer: 'organs', style: 'minimal', expectedParts: '1.5' }).ok, false);
  assert.equal(validateCreateForm({ name: 'a', layer: 'organs', style: 'minimal', expectedParts: '65' }).ok, false);
});

test('validateJobId and url builders reject malformed ids', () => {
  assert.ok(validateJobId('j_20261203_001').ok);
  assert.equal(validateJobId('../etc').ok, false);
  assert.equal(jobUrl('j_20261203_001'), '/api/jobs/j_20261203_001');
  assert.equal(candidateUrl('j_20261203_001'), '/api/jobs/j_20261203_001/candidate.svg');
  assert.equal(publishUrl('j_20261203_001'), '/api/jobs/j_20261203_001/publish');
  assert.throws(() => jobUrl('j_1/../x'));
  assert.equal(
    maskUrl('j_20261203_001', { color: '#FF0000', tolerance: '40' }),
    '/api/jobs/j_20261203_001/mask?color=%23ff0000&tolerance=40',
  );
  assert.throws(() => maskUrl('j_20261203_001', { color: 'red', tolerance: 10 }));
});

test('validateMaskFile: type and size limits', () => {
  assert.ok(validateMaskFile({ name: 'a.png', type: 'image/png', size: 1000 }).ok);
  assert.ok(validateMaskFile({ name: 'a.png', type: '', size: 1000 }).ok);
  assert.ok(validateMaskFile({ name: 'a.png', type: 'image/png', size: MAX_MASK_BYTES }).ok);
  assert.equal(validateMaskFile({ name: 'a.png', type: 'image/png', size: MAX_MASK_BYTES + 1 }).ok, false);
  assert.equal(validateMaskFile({ name: 'a.jpg', type: 'image/jpeg', size: 10 }).ok, false);
  assert.equal(validateMaskFile({ name: 'a.png', type: 'image/png', size: 0 }).ok, false);
  assert.equal(validateMaskFile(null).ok, false);
});

test('validateMaskParams and hasPngSignature', () => {
  assert.deepEqual(validateMaskParams({ color: '#AABBCC', tolerance: '0' }), { ok: true, errors: {}, color: '#aabbcc', tolerance: 0 });
  assert.equal(validateMaskParams({}).tolerance, 30);
  assert.equal(validateMaskParams({ color: '#fff', tolerance: 10 }).ok, false);
  assert.equal(validateMaskParams({ color: '#ffffff', tolerance: 256 }).ok, false);
  assert.equal(validateMaskParams({ color: '#ffffff', tolerance: '-1' }).ok, false);
  assert.ok(hasPngSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])));
  assert.equal(hasPngSignature(new Uint8Array([1, 2, 3])), false);
});

test('toCreateResult: existing part gets a new-version notice', () => {
  const fresh = toCreateResult(201, { ok: true, job: { id: 'j_20261203_001', name: 'gan' }, existing: false });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.notice, null);
  const dup = toCreateResult(201, { ok: true, job: { id: 'j_20261203_002', name: 'gan' }, existing: true, message: 'will create a new version instead of overwriting' });
  assert.equal(dup.existing, true);
  assert.match(dup.notice, /new version/);
  const err = toCreateResult(400, { ok: false, error: 'Part name is required' });
  assert.deepEqual(err, { ok: false, error: 'Part name is required' });
  assert.match(toCreateResult(500, null).error, /HTTP 500/);
});

test('reviewText and toJobViewModel: needs_review shows detected vs expected', () => {
  assert.match(reviewText({ detected: 3, expected: 2, reason: 'Count mismatch' }), /Detected 3 parts, expected 2\. Count mismatch/);
  assert.match(reviewText({ detected: 1, expected: 2 }), /Detected 1 part, expected 2\./);
  assert.equal(reviewText(null), null);

  const vm = toJobViewModel(
    { id: 'j_20261203_001', name: 'gan', layer: 'organs', style: 'minimal', gender: 'both', status: 'needs_review', expectedParts: 2, review: { detected: 3, expected: 2, reason: 'x' } },
    { hasCandidate: true },
  );
  assert.equal(vm.tone, 'warn');
  assert.match(vm.review, /Detected 3 parts, expected 2/);
  assert.equal(vm.canUpload, true);
  assert.equal(vm.canPublish, false);
});

test('toJobViewModel: publish only when ready, with a candidate, and not busy', () => {
  const base = { id: 'j_20261203_001', name: 'gan', layer: 'organs', style: 'minimal', gender: 'both', expectedParts: 1 };
  assert.equal(toJobViewModel({ ...base, status: 'ready' }, { hasCandidate: true }).canPublish, true);
  assert.equal(toJobViewModel({ ...base, status: 'ready' }, { hasCandidate: false }).canPublish, false);
  assert.equal(toJobViewModel({ ...base, status: 'ready' }, { hasCandidate: true, busy: true }).canPublish, false);
  assert.equal(toJobViewModel({ ...base, status: 'created' }, { hasCandidate: true }).canPublish, false);
  assert.equal(toJobViewModel({ ...base, status: 'ready' }).canUpload, false);
  assert.equal(toJobViewModel({ ...base, status: 'published' }).canUpload, false);
  assert.equal(toJobViewModel({ ...base, status: 'created' }).canUpload, true);
  assert.equal(toJobViewModel({ ...base, status: 'masked' }).transient, true);
  assert.equal(toJobViewModel(null), null);
  assert.equal(toJobViewModel({ ...base, status: 'weird' }).tone, 'warn');
});

test('toPublishResult: success and failure with stage and truncated output', () => {
  const ok = toPublishResult(200, { ok: true, published: { layer: 'organs', id: 'gan', version: '20261203_101500', note: 'not registered' } });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /Published gan.*20261203_101500.*not registered/);

  const long = 'x'.repeat(5000) + 'TAIL';
  const fail = toPublishResult(422, { ok: false, error: 'Asset validation failed; publish was blocked', stage: 'validate', output: long });
  assert.equal(fail.ok, false);
  assert.equal(fail.stage, 'validate');
  assert.ok(fail.output.length < 1600);
  assert.ok(fail.output.endsWith('TAIL'));
  assert.match(fail.output, /^\.\.\.\(truncated\)/);

  assert.match(toPublishResult(0, undefined).message, /Publish failed/);
  assert.equal(truncateOutput('short'), 'short');
});

test('sanitizePathAttrs: whitelists d and fill-rule only', () => {
  assert.deepEqual(sanitizePathAttrs({ d: 'M0 0L10 10Z', 'fill-rule': 'evenodd' }), { d: 'M0 0L10 10Z', fillRule: 'evenodd' });
  assert.deepEqual(sanitizePathAttrs({ d: 'M0,0 C1e1,2 3,4.5 -5,6z', 'fill-rule': 'bogus' }), { d: 'M0,0 C1e1,2 3,4.5 -5,6z', fillRule: 'nonzero' });
  assert.equal(sanitizePathAttrs({ d: 'M0 0 <script>' }), null);
  assert.equal(sanitizePathAttrs({ d: 'url(javascript:alert(1))' }), null);
  assert.equal(sanitizePathAttrs({ d: '' }), null);
  assert.equal(sanitizePathAttrs({}), null);
  assert.equal(sanitizePathAttrs(null), null);
  assert.equal(sanitizePathAttrs({ d: 'M0 0' + ' L1 1'.repeat(100000) }), null);
});

test('extractSafePaths (text scanner): drops scripts, event handlers and unsafe paths', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920" onload="alert(1)">' +
    '<script>alert(1)</script>' +
    '<path id="a" d="M1 2L3 4Z" fill="red" onclick="alert(2)" fill-rule="evenodd"/>' +
    '<path d="M0 0 &lt;img onerror=x&gt;"/>' +
    "<path d='M5 5L6 6Z'/>" +
    '<foreignObject><iframe src="javascript:alert(3)"/></foreignObject>' +
    '</svg>';
  const r = extractSafePaths(svg);
  assert.equal(r.ok, true);
  assert.deepEqual(r.paths, [
    { d: 'M1 2L3 4Z', fillRule: 'evenodd' },
    { d: 'M5 5L6 6Z', fillRule: 'nonzero' },
  ]);
  for (const p of r.paths) assert.deepEqual(Object.keys(p).sort(), ['d', 'fillRule']);
});

test('extractSafePaths: handles empty svg, non-svg input, path cap and DOMParser branch', () => {
  assert.deepEqual(extractSafePaths('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 920"></svg>'), { ok: true, paths: [] });
  assert.equal(extractSafePaths('<html></html>').ok, false);
  assert.equal(extractSafePaths(null).ok, false);

  const many = '<svg>' + '<path d="M0 0L1 1Z"/>'.repeat(MAX_PATHS + 50) + '</svg>';
  assert.equal(extractSafePaths(many).paths.length, MAX_PATHS);

  // 浏览器分支：用最小替身验证只读取 d 与 fill-rule，并识别 parsererror
  const makeParser = (paths, hasError = false) =>
    class {
      parseFromString() {
        return {
          querySelector: (sel) => (sel === 'parsererror' && hasError ? {} : null),
          querySelectorAll: () =>
            paths.map((p) => ({ getAttribute: (n) => (n in p ? p[n] : null) })),
        };
      }
    };
  const viaDom = extractSafePaths('<svg/>', {
    DOMParserImpl: makeParser([{ d: 'M0 0L2 2Z', 'fill-rule': 'evenodd', onclick: 'x' }, { d: 'javascript:1' }]),
  });
  assert.deepEqual(viaDom.paths, [{ d: 'M0 0L2 2Z', fillRule: 'evenodd' }]);
  assert.equal(extractSafePaths('<svg/>', { DOMParserImpl: makeParser([], true) }).ok, false);
});
