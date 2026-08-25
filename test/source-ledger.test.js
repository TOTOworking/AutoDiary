'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createSourceLedger, describeSource, sourceKey } = require('../src/state/source-ledger');

const CANDIDATE_ID = 'ce_123e4567-e89b-12d3-a456-426614174000';
function source(overrides = {}) {
  return { conversation_id: 'conversation-1', message_id: 'message-1', text: 'private chat text', logical_day: '2026-08-25', ...overrides };
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-ledger-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledgerPath = path.join(directory, 'source-ledger.jsonl');
  return { ledgerPath, ledger: createSourceLedger({ ledger_path: ledgerPath }) };
}

test('new source is new and deterministic queries remain identical', async (t) => {
  const { ledger } = await fixture(t);
  assert.deepEqual(await ledger.lookup(source()), { ok: true, state: 'new' });
  assert.deepEqual(await ledger.lookup(source()), await ledger.lookup(source()));
});

test('candidate_written and no_candidate become processed', async (t) => {
  for (const status of ['candidate_written', 'no_candidate']) {
    const { ledger } = await fixture(t);
    assert.equal((await ledger.recordDiscovered(source())).ok, true);
    const written = status === 'candidate_written'
      ? await ledger.recordCandidateWritten(source(), [CANDIDATE_ID])
      : await ledger.recordNoCandidate(source());
    assert.equal(written.ok, true);
    assert.equal((await ledger.lookup(source())).state, 'processed');
  }
});

test('failed and discovered are retryable while needs_review is preserved', async (t) => {
  for (const [status, expected] of [['discovered', 'retryable'], ['failed', 'retryable'], ['needs_review', 'needs_review']]) {
    const { ledger } = await fixture(t);
    await ledger.recordDiscovered(source());
    if (status === 'failed') await ledger.recordFailed(source());
    if (status === 'needs_review') await ledger.recordNeedsReview(source());
    assert.equal((await ledger.lookup(source())).state, expected);
  }
});

test('same identity with changed text is source_changed and is not appended', async (t) => {
  const { ledgerPath, ledger } = await fixture(t);
  await ledger.recordDiscovered(source());
  const before = await fs.readFile(ledgerPath, 'utf8');
  const changed = source({ text: 'changed secret text' });
  assert.equal((await ledger.lookup(changed)).error_code, 'source_changed');
  assert.equal((await ledger.recordFailed(changed)).error_code, 'source_changed');
  assert.equal(await fs.readFile(ledgerPath, 'utf8'), before);
});

test('source key and UTF-8 content hash are deterministic and separated', () => {
  const first = describeSource(source());
  const second = describeSource(source());
  assert.deepEqual(first, second);
  assert.equal(first.source_key, sourceKey('conversation-1', 'message-1'));
  assert.match(first.source_key, /^sha256:[0-9a-f]{64}$/);
  assert.match(first.content_sha256, /^[0-9a-f]{64}$/);
  assert.equal(first.source_key.includes(source().text), false);
  assert.notEqual(describeSource(source({ text: 'different' })).content_sha256, first.content_sha256);
  assert.equal(describeSource(source({ text: 'different' })).source_key, first.source_key);
});

test('candidate IDs and state transitions fail closed', async (t) => {
  const { ledger } = await fixture(t);
  assert.equal((await ledger.recordCandidateWritten(source(), [CANDIDATE_ID])).error_code, 'invalid_state_transition');
  await ledger.recordDiscovered(source());
  for (const ids of [[], ['bad'], [CANDIDATE_ID, CANDIDATE_ID]]) {
    assert.equal((await ledger.recordCandidateWritten(source(), ids)).error_code, 'invalid_ledger_entry');
  }
  await ledger.recordNoCandidate(source());
  assert.equal((await ledger.recordFailed(source())).error_code, 'invalid_state_transition');
});

test('ledger is append-only and does not store raw message text', async (t) => {
  const { ledgerPath, ledger } = await fixture(t);
  await ledger.recordDiscovered(source());
  const first = await fs.readFile(ledgerPath, 'utf8');
  await ledger.recordCandidateWritten(source(), [CANDIDATE_ID]);
  const second = await fs.readFile(ledgerPath, 'utf8');
  assert.equal(second.startsWith(first), true);
  assert.equal(second.includes(source().text), false);
  assert.equal(second.trim().split('\n').length, 2);
});

test('malformed JSONL and a partial final line fail closed', async (t) => {
  for (const content of ['not-json\n', '{}']) {
    const { ledgerPath, ledger } = await fixture(t);
    await fs.writeFile(ledgerPath, content);
    const result = await ledger.lookup(source());
    assert.equal(result.error_code, 'ledger_corrupt');
    assert.equal(JSON.stringify(result).includes(content), false);
  }
});

test('invalid config and source identity are rejected safely', async (t) => {
  assert.throws(() => createSourceLedger({ ledger_path: 'relative.jsonl' }), (error) => error.code === 'invalid_ledger_config');
  const { ledger } = await fixture(t);
  assert.equal((await ledger.lookup({ ...source(), text: undefined })).error_code, 'invalid_source_identity');
});
