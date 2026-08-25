'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createRunLock, readRunLock, releaseRunLock } = require('../src/state/run-lock');

const UUID = '123e4567-e89b-12d3-a456-426614174000';
const NOW = '2026-08-25T18:00:00.000Z';
const deps = { random_uuid: () => UUID, now: () => NOW };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-lock-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, 'automation', 'locks', 'autolog.lock');
}
function config(lockPath) { return { lock_path: lockPath, owner: 'autolog', logical_day: '2026-08-25' }; }

test('creates and reads a closed run lock', async (t) => {
  const lockPath = await fixture(t);
  const created = await createRunLock(config(lockPath), deps);
  assert.equal(created.ok, true);
  const read = await readRunLock(lockPath);
  assert.deepEqual(read.lock, { schema_version: 'run-lock.v1', lock_id: `lock_${UUID}`, owner: 'autolog', created_at: NOW, logical_day: '2026-08-25' });
  assert.deepEqual(await createRunLock(config(lockPath), deps), { ok: false, error_code: 'lock_exists', reason: 'run lock already exists' });
});

test('existing lock is never overwritten or truncated', async (t) => {
  const lockPath = await fixture(t);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const original = 'existing opaque lock bytes';
  await fs.writeFile(lockPath, original);
  assert.equal((await createRunLock(config(lockPath), deps)).error_code, 'lock_exists');
  assert.equal(await fs.readFile(lockPath, 'utf8'), original);
});

test('corrupt, missing-field, and unknown-field locks fail closed', async (t) => {
  for (const value of ['not-json', JSON.stringify({ schema_version: 'run-lock.v1' }), JSON.stringify({ schema_version: 'run-lock.v1', extra: true })]) {
    const lockPath = await fixture(t);
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    await fs.writeFile(lockPath, value);
    const result = await readRunLock(lockPath);
    assert.equal(result.error_code, 'lock_corrupt');
    assert.equal(JSON.stringify(result).includes(value), false);
    assert.equal(JSON.stringify(result).includes(lockPath), false);
  }
});

test('owner can release and then reacquire the lock', async (t) => {
  const lockPath = await fixture(t);
  const first = await createRunLock(config(lockPath), deps);
  assert.deepEqual(await releaseRunLock(first.lock), { ok: true, released: true });
  assert.equal((await readRunLock(lockPath)).error_code, 'lock_not_found');
  assert.equal((await createRunLock(config(lockPath), deps)).ok, true);
});

test('wrong lock ID or owner cannot release another run lock', async (t) => {
  const lockPath = await fixture(t);
  const created = await createRunLock(config(lockPath), deps);
  const wrongId = { ...created.lock, lock_id: 'lock_223e4567-e89b-12d3-a456-426614174000' };
  const wrongOwner = { ...created.lock, owner: 'attacker' };
  assert.equal((await releaseRunLock(wrongId)).error_code, 'invalid_lock_release');
  assert.equal((await releaseRunLock(wrongOwner)).error_code, 'invalid_lock_release');
  assert.equal((await readRunLock(lockPath)).ok, true);
});

test('two concurrent exclusive creates yield exactly one winner', async (t) => {
  const lockPath = await fixture(t);
  const results = await Promise.all([createRunLock(config(lockPath), deps), createRunLock(config(lockPath), deps)]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => result.error_code === 'lock_exists').length, 1);
});

test('lock contains no secrets, chat, Candidates, or Vault paths', async (t) => {
  const lockPath = await fixture(t);
  await createRunLock(config(lockPath), deps);
  const text = await fs.readFile(lockPath, 'utf8');
  for (const forbidden of ['API_KEY', 'Authorization', 'candidate', 'chat', 'vault']) assert.equal(text.toLowerCase().includes(forbidden.toLowerCase()), false);
});

test('injected identical inputs produce stable lock content', async (t) => {
  const firstPath = await fixture(t);
  const secondPath = await fixture(t);
  await createRunLock(config(firstPath), deps);
  await createRunLock(config(secondPath), deps);
  assert.equal(await fs.readFile(firstPath, 'utf8'), await fs.readFile(secondPath, 'utf8'));
});

test('invalid config and missing lock return stable safe errors', async (t) => {
  const lockPath = await fixture(t);
  assert.equal((await createRunLock({ ...config(lockPath), owner: 'other' }, deps)).error_code, 'invalid_lock_config');
  assert.equal((await readRunLock(lockPath)).error_code, 'lock_not_found');
});
