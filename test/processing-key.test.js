'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createProcessingKey } = require('../src/processing-key');

const HASH = 'a'.repeat(64);
const FINGERPRINT = 'b'.repeat(64);
function input(overrides = {}) {
  return {
    logical_day: '2026-08-25', source_status: 'present', source_sha256: HASH,
    candidate_count: 1, processor_version: 'p1', instruction_version: 'i1',
    generation_profile: { provider: 'fake', model: 'm1', config_fingerprint: FINGERPRINT },
    ...overrides,
  };
}

test('processing key is stable and responds to every canonical input', () => {
  const base = createProcessingKey(input());
  assert.equal(createProcessingKey(input()), base);
  for (const change of [
    { source_sha256: 'c'.repeat(64) }, { processor_version: 'p2' },
    { instruction_version: 'i2' },
    { generation_profile: { provider: 'other', model: 'm1', config_fingerprint: FINGERPRINT } },
    { generation_profile: { provider: 'fake', model: 'm2', config_fingerprint: FINGERPRINT } },
    { generation_profile: { provider: 'fake', model: 'm1', config_fingerprint: 'd'.repeat(64) } },
  ]) assert.notEqual(createProcessingKey(input(change)), base);
});

test('missing and empty have distinct processing keys', () => {
  const common = { candidate_count: 0, generation_profile: null };
  const missing = createProcessingKey(input({ ...common, source_status: 'missing', source_sha256: null }));
  const empty = createProcessingKey(input({ ...common, source_status: 'empty', source_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }));
  assert.notEqual(missing, empty);
});

test('runtime and path metadata cannot be supplied to processing key', () => {
  for (const field of ['run_id', 'generated_at', 'request_id', 'candidate_directory', 'artifact_path']) {
    assert.throws(() => createProcessingKey(input({ [field]: 'ignored?' })), /fields/);
  }
});

test('strict hash validation rejects a trailing newline', () => {
  assert.throws(() => createProcessingKey(input({ source_sha256: `${HASH}\n` })), /hash/);
});
