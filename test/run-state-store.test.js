'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createRunStateStore } = require('../src/state/run-state-store');

const DAY = '2026-08-25';
const RUN_ID = 'run_123e4567-e89b-12d3-a456-426614174000';
const HASH = 'a'.repeat(64);
const PK = `pk_${'b'.repeat(64)}`;

async function fixture(t, fsImpl = fs) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-run-state-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, store: createRunStateStore({ state_root: root }, { fs_impl: fsImpl }) };
}

async function create(store) { return store.createRun({ run_id: RUN_ID, logical_day: DAY }); }
async function advanceToApplied(store) {
  await store.advanceRun(DAY, 'source_loaded', { source_snapshot_sha256: HASH });
  await store.advanceRun(DAY, 'candidates_built', { candidate_file: 'candidates/2026-08-25.jsonl', candidate_count: 1 });
  await store.advanceRun(DAY, 'dtp_generated', { processing_key: PK, dtp_artifact: 'dtp/2026-08-25.json' });
  await store.advanceRun(DAY, 'routed', {});
  await store.advanceRun(DAY, 'previewed', { preview_identity: `sha256:${HASH}` });
  await store.advanceRun(DAY, 'approved', { approval_status: 'approved' });
  return store.advanceRun(DAY, 'applied', { apply_status: 'applied' });
}

test('creates, loads, and rejects duplicate logical-day runs', async (t) => {
  const { store } = await fixture(t);
  const created = await create(store);
  assert.equal(created.manifest.stage, 'created');
  assert.deepEqual((await store.loadRun(DAY)).manifest, created.manifest);
  assert.equal((await create(store)).error_code, 'run_already_exists');
});

test('advances through every checkpoint and completes only when applied', async (t) => {
  const { store } = await fixture(t);
  await create(store);
  assert.deepEqual(await store.isCompleted(DAY), { ok: true, completed: false });
  const applied = await advanceToApplied(store);
  assert.equal(applied.ok, true);
  assert.equal(applied.manifest.stage, 'applied');
  assert.equal(applied.manifest.approval_status, 'approved');
  assert.equal(applied.manifest.apply_status, 'applied');
  assert.deepEqual(await store.isCompleted(DAY), { ok: true, completed: true });
});

test('rejects skipped, backward, authority-changing, and closed-patch violations', async (t) => {
  const { store } = await fixture(t);
  await create(store);
  assert.equal((await store.advanceRun(DAY, 'candidates_built', { candidate_file: 'x', candidate_count: 0 })).error_code, 'invalid_stage_transition');
  await store.advanceRun(DAY, 'source_loaded', { source_snapshot_sha256: HASH });
  assert.equal((await store.advanceRun(DAY, 'created', {})).error_code, 'invalid_stage_transition');
  for (const patch of [{ run_id: RUN_ID }, { logical_day: DAY }, { source_snapshot_sha256: HASH, extra: true }]) {
    assert.equal((await store.advanceRun(DAY, 'candidates_built', patch)).error_code, 'invalid_run_patch');
  }
});

test('any active stage can fail, failure requires a safe code, and cannot resume', async (t) => {
  const { store } = await fixture(t);
  await create(store);
  assert.equal((await store.failRun(DAY, '')).error_code, 'invalid_stage_transition');
  const failed = await store.failRun(DAY, 'provider_failed');
  assert.equal(failed.manifest.stage, 'failed');
  assert.equal(failed.manifest.error_code, 'provider_failed');
  assert.equal((await store.advanceRun(DAY, 'source_loaded', { source_snapshot_sha256: HASH })).error_code, 'invalid_stage_transition');
});

test('applied is terminal', async (t) => {
  const { store } = await fixture(t);
  await create(store);
  await advanceToApplied(store);
  assert.equal((await store.failRun(DAY, 'late_failure')).error_code, 'invalid_stage_transition');
  assert.equal((await store.advanceRun(DAY, 'applied', { apply_status: 'applied' })).error_code, 'invalid_stage_transition');
});

test('malformed manifests fail closed without exposing content or root', async (t) => {
  const { root, store } = await fixture(t);
  await fs.mkdir(path.join(root, 'runs'));
  const secret = 'raw chat API_KEY secret';
  await fs.writeFile(path.join(root, 'runs', `${DAY}.json`), `{${secret}`);
  const result = await store.loadRun(DAY);
  assert.equal(result.error_code, 'run_state_corrupt');
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes(root), false);
});

test('atomic replacement failure preserves the previous manifest', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-run-state-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const normal = createRunStateStore({ state_root: root });
  await create(normal);
  const before = await fs.readFile(path.join(root, 'runs', `${DAY}.json`), 'utf8');
  const failingFs = Object.assign({}, fs, { rename: async () => { throw new Error('injected'); } });
  const failing = createRunStateStore({ state_root: root }, { fs_impl: failingFs });
  assert.equal((await failing.advanceRun(DAY, 'source_loaded', { source_snapshot_sha256: HASH })).error_code, 'run_state_write_failed');
  assert.equal(await fs.readFile(path.join(root, 'runs', `${DAY}.json`), 'utf8'), before);
});

test('manifest is deterministic and stores no raw chat or secrets', async (t) => {
  const { root, store } = await fixture(t);
  const first = await create(store);
  const loaded = await store.loadRun(DAY);
  assert.deepEqual(first.manifest, loaded.manifest);
  const text = await fs.readFile(path.join(root, 'runs', `${DAY}.json`), 'utf8');
  for (const forbidden of ['raw chat', 'API key', 'Authorization', 'evidence']) assert.equal(text.includes(forbidden), false);
});

test('invalid config and missing runs return stable errors', async (t) => {
  assert.throws(() => createRunStateStore({ state_root: 'relative' }), (error) => error.code === 'invalid_run_state_config');
  const { store } = await fixture(t);
  assert.equal((await store.loadRun(DAY)).error_code, 'run_not_found');
});
