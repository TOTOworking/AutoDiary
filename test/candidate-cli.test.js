'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const CLI = path.join(__dirname, '..', 'src', 'index.js');

function candidate(id) {
  return {
    id,
    captured_at: '2026-08-25T02:40:57.697+08:00',
    claim: 'CLI integration',
    evidence: 'temporary fixture',
  };
}

function runCli(directory, day) {
  return spawnSync(process.execPath, [CLI, 'candidates', 'read', day], {
    encoding: 'utf8',
    env: { ...process.env, AUTOLOG_CANDIDATE_DIR: directory },
  });
}

test('real CLI reads valid, malformed, and missing Candidate files', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autolog-cli-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const validDay = '2026-08-25';
  const malformedDay = '2026-08-26';
  const missingDay = '2026-08-27';
  const first = JSON.stringify(candidate('ce_123e4567-e89b-12d3-a456-426614174000'));
  const second = JSON.stringify(candidate('ce_223e4567-e89b-12d3-a456-426614174000'));

  fs.writeFileSync(path.join(directory, `${validDay}.jsonl`), `${first}\n${second}\n`);
  fs.writeFileSync(path.join(directory, `${malformedDay}.jsonl`), `${first}\n{bad json\n`);

  const valid = runCli(directory, validDay);
  assert.equal(valid.status, 0);
  assert.equal(valid.stderr, '');
  const validResult = JSON.parse(valid.stdout);
  assert.equal(validResult.ok, true);
  assert.equal(validResult.candidate_count, 2);

  const malformed = runCli(directory, malformedDay);
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stderr, '');
  const malformedResult = JSON.parse(malformed.stdout);
  assert.equal(malformedResult.ok, false);
  assert.equal(malformedResult.error_code, 'invalid_candidate_file');
  assert.equal(malformedResult.line, 2);
  assert.equal(malformedResult.candidates, undefined);
  assert.equal(malformedResult.candidate_count, undefined);

  const missing = runCli(directory, missingDay);
  assert.equal(missing.status, 0);
  assert.equal(missing.stderr, '');
  const missingResult = JSON.parse(missing.stdout);
  assert.equal(missingResult.ok, true);
  assert.equal(missingResult.candidate_count, 0);
  assert.deepEqual(missingResult.candidates, []);
});
