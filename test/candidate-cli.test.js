'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { main } = require('../src/index');

function candidate(id) {
  return {
    id,
    captured_at: '2026-08-25T02:40:57.697+08:00',
    claim: 'CLI integration',
    evidence: 'temporary fixture',
  };
}

async function runCli(directory, day) {
  const previousDirectory = process.env.AUTOLOG_CANDIDATE_DIR;
  const previousWrite = process.stdout.write;
  let stdout = '';
  process.env.AUTOLOG_CANDIDATE_DIR = directory;
  process.stdout.write = (chunk) => { stdout += chunk; return true; };
  try {
    const status = await main(['candidates', 'read', day]);
    return { status, stdout, stderr: '' };
  } finally {
    process.stdout.write = previousWrite;
    if (previousDirectory === undefined) delete process.env.AUTOLOG_CANDIDATE_DIR;
    else process.env.AUTOLOG_CANDIDATE_DIR = previousDirectory;
  }
}

test('CLI main reads valid, malformed, and missing Candidate files', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autolog-cli-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const validDay = '2026-08-25';
  const malformedDay = '2026-08-26';
  const missingDay = '2026-08-27';
  const first = JSON.stringify(candidate('ce_123e4567-e89b-12d3-a456-426614174000'));
  const second = JSON.stringify(candidate('ce_223e4567-e89b-12d3-a456-426614174000'));

  fs.writeFileSync(path.join(directory, `${validDay}.jsonl`), `${first}\n${second}\n`);
  fs.writeFileSync(path.join(directory, `${malformedDay}.jsonl`), `${first}\n{bad json\n`);

  const valid = await runCli(directory, validDay);
  assert.equal(valid.status, 0);
  assert.equal(valid.stderr, '');
  const validResult = JSON.parse(valid.stdout);
  assert.equal(validResult.ok, true);
  assert.equal(validResult.candidate_count, 2);

  const malformed = await runCli(directory, malformedDay);
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stderr, '');
  const malformedResult = JSON.parse(malformed.stdout);
  assert.equal(malformedResult.ok, false);
  assert.equal(malformedResult.error_code, 'invalid_candidate_file');
  assert.equal(malformedResult.line, 2);
  assert.equal(malformedResult.candidates, undefined);
  assert.equal(malformedResult.candidate_count, undefined);

  const missing = await runCli(directory, missingDay);
  assert.equal(missing.status, 0);
  assert.equal(missing.stderr, '');
  const missingResult = JSON.parse(missing.stdout);
  assert.equal(missingResult.ok, true);
  assert.equal(missingResult.candidate_count, 0);
  assert.deepEqual(missingResult.candidates, []);
});
