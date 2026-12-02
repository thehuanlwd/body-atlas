import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateLayerName,
  validateVersionId,
  versionsUrl,
  versionSvgUrl,
  rollbackUrl,
  rollbackPayload,
  formatVersionTime,
  formatSource,
  toVersionsViewModel,
  toRollbackResult,
  rollbackConfirmText,
  partFromJob,
} from './versions-panel.logic.mjs';

test('validateLayerName / validateVersionId', () => {
  for (const l of ['skeleton', 'organs', 'circulation', 'muscle']) assert.equal(validateLayerName(l).ok, true);
  for (const l of ['', 'Organs', 'flesh', '../organs', null, undefined, 3]) assert.equal(validateLayerName(l).ok, false, String(l));
  for (const v of ['20261203_101500', '20261203_101500_001']) assert.equal(validateVersionId(v).ok, true);
  for (const v of ['', '2026', '20261203_101500_1', '../20261203_101500', '20261203_101500.svg', '20261203_101500\n', null, 5]) {
    assert.equal(validateVersionId(v).ok, false, String(v));
  }
});

test('URL builders: build the expected endpoints', () => {
  assert.equal(versionsUrl('organs', 'gan'), '/api/parts/organs/gan/versions');
  assert.equal(rollbackUrl('muscle', 'xiao_chang-2'), '/api/parts/muscle/xiao_chang-2/rollback');
  assert.equal(versionSvgUrl('organs', 'gan', '20261203_101500_002'), '/api/parts/organs/gan/versions/20261203_101500_002.svg');
  assert.deepEqual(rollbackPayload('20261203_101500'), { version: '20261203_101500' });
});

test('URL builders: reject illegal layer / part / version, including traversal', () => {
  assert.throws(() => versionsUrl('nope', 'gan'), /Unknown layer/);
  for (const bad of ['', '../gan', 'a/b', 'Gan', 'a b', '%2e%2e', 'x'.repeat(65), null]) {
    assert.throws(() => versionsUrl('organs', bad), Error, String(bad));
    assert.throws(() => rollbackUrl('organs', bad), Error, String(bad));
  }
  for (const bad of ['../x', '20261203_101500/../x', '', '20261203_1015', 7]) {
    assert.throws(() => versionSvgUrl('organs', 'gan', bad), /Invalid version/, String(bad));
    assert.throws(() => rollbackPayload(bad), /Invalid version/, String(bad));
  }
});

test('formatVersionTime: readable time with optional sequence suffix', () => {
  assert.equal(formatVersionTime('20261203_101500'), '2026-12-03 10:15:00');
  assert.equal(formatVersionTime('20261203_101500_002'), '2026-12-03 10:15:00 (#002)');
  assert.equal(formatVersionTime('weird\u0000text'), 'weirdtext');
});

test('formatSource: job / rollback / baseline / manual / unknown / other', () => {
  assert.deepEqual(formatSource('job:j_20261203_001'), { kind: 'job', text: 'AI job j_20261203_001' });
  assert.deepEqual(formatSource('rollback:20261203_101500'), { kind: 'rollback', text: 'Rollback to 20261203_101500' });
  assert.deepEqual(formatSource('baseline:j_20261203_001'), { kind: 'baseline', text: 'Baseline before job j_20261203_001' });
  assert.deepEqual(formatSource('manual'), { kind: 'manual', text: 'Manual save' });
  assert.deepEqual(formatSource('unknown'), { kind: 'unknown', text: 'Unknown source' });
  assert.deepEqual(formatSource(undefined), { kind: 'unknown', text: 'Unknown source' });
  assert.deepEqual(formatSource('job:'), { kind: 'other', text: 'job:' });
  assert.deepEqual(formatSource('custom'), { kind: 'other', text: 'custom' });
});

test('toVersionsViewModel: empty list', () => {
  const vm = toVersionsViewModel(200, { ok: true, versions: [] });
  assert.deepEqual(vm, { ok: true, items: [] });
});

test('toVersionsViewModel: newest first, marks latest, drops invalid and duplicate entries', () => {
  const vm = toVersionsViewModel(200, {
    ok: true,
    versions: [
      { version: '20261203_101500', source: 'job:j_20261203_001' },
      { version: '20261203_101500_001', source: 'rollback:20261203_101500' },
      { version: '../evil', source: 'manual' },
      null,
      { version: '20261203_101500', source: 'manual' },
      { version: '20261203_090000' },
    ],
  });
  assert.equal(vm.ok, true);
  assert.deepEqual(vm.items.map((i) => i.version), ['20261203_101500_001', '20261203_101500', '20261203_090000']);
  assert.deepEqual(vm.items.map((i) => i.isLatest), [true, false, false]);
  assert.equal(vm.items[0].sourceText, 'Rollback to 20261203_101500');
  assert.equal(vm.items[0].sourceKind, 'rollback');
  assert.equal(vm.items[1].label, '2026-12-03 10:15:00');
  assert.equal(vm.items[2].sourceText, 'Unknown source');
});

test('toVersionsViewModel: server errors map to English messages', () => {
  assert.deepEqual(toVersionsViewModel(400, { ok: false, error: 'Unknown layer "x"' }), { ok: false, error: 'Unknown layer "x"' });
  assert.match(toVersionsViewModel(500, null).error, /Could not load versions \(HTTP 500\)/);
  assert.match(toVersionsViewModel(200, { ok: true }).error, /Could not load versions/);
});

test('toRollbackResult: success and failure', () => {
  const ok = toRollbackResult(201, { ok: true, version: '20261203_102000', source: 'rollback:20261203_101500' }, '20261203_101500');
  assert.equal(ok.ok, true);
  assert.equal(ok.version, '20261203_102000');
  assert.match(ok.message, /20261203_101500/);
  assert.match(ok.message, /new version 20261203_102000/);

  const nf = toRollbackResult(404, { ok: false, error: 'Version not found' }, '20200101_000000');
  assert.deepEqual(nf, { ok: false, message: 'Version not found' });
  assert.match(toRollbackResult(0, null, '20261203_101500').message, /Rollback failed \(HTTP 0\)/);
  assert.equal(toRollbackResult(201, { ok: true, version: '../x' }, '20261203_101500').ok, false, 'a bad version from the server is not trusted');
});

test('rollbackConfirmText mentions the part and version and that history is kept', () => {
  const t = rollbackConfirmText('gan', '20261203_101500');
  assert.match(t, /gan/);
  assert.match(t, /20261203_101500/);
  assert.match(t, /kept/);
});

test('partFromJob: layer + name from a job, null when unusable', () => {
  assert.deepEqual(partFromJob({ layer: 'organs', name: 'gan' }), { layer: 'organs', partId: 'gan' });
  assert.equal(partFromJob(null), null);
  assert.equal(partFromJob({ layer: 'bad', name: 'gan' }), null);
  assert.equal(partFromJob({ layer: 'organs', name: '../gan' }), null);
});
