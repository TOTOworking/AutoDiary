'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { readCandidateFile, readCandidates } = require('../src/candidate-reader');
const { getCandidateDirectory } = require('../src/config');

const DAY = '2026-08-25';
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function validCandidate(overrides = {}) {
  return {
    id: 'ce_123e4567-e89b-12d3-a456-426614174000',
    captured_at: '2026-08-25T02:40:57.697+08:00',
    claim: '完成测试 ✅',
    evidence: '终端显示成功',
    ...overrides,
  };
}

async function fixture(t, lines, ending = '\n') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, `${DAY}.jsonl`);
  const content = Array.isArray(lines) ? lines.join('\n') + ending : lines;
  await fs.writeFile(file, content, 'utf8');
  return { directory, file, content };
}

test('missing file returns a successful empty result', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, true);
  assert.equal(result.source_status, 'missing');
  assert.equal(result.source_sha256, null);
  assert.equal(result.candidate_count, 0);
  assert.deepEqual(result.candidates, []);
});

test('empty file returns empty status and the zero-byte hash', async (t) => {
  const { directory } = await fixture(t, '');
  const result = await readCandidates(directory, DAY);
  assert.equal(result.source_status, 'empty');
  assert.equal(result.source_sha256, EMPTY_SHA);
  assert.equal(result.candidate_count, 0);
});

test('hash is over exact bytes including line endings and trailing newline', async (t) => {
  const line = JSON.stringify(validCandidate());
  const variants = [line, `${line}\n`, `${line}\r\n`];
  const hashes = [];
  for (const content of variants) {
    const { directory } = await fixture(t, content);
    const result = await readCandidates(directory, DAY);
    assert.equal(result.source_status, 'present');
    hashes.push(result.source_sha256);
  }
  assert.equal(new Set(hashes).size, 3);
});

test('reads one valid confirmed candidate without mode', async (t) => {
  const candidate = validCandidate();
  const { directory } = await fixture(t, [JSON.stringify(candidate)]);
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, true);
  assert.equal(result.candidate_count, 1);
  assert.deepEqual(result.candidates, [candidate]);
});

test('reads only an explicitly specified Candidate file', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const candidate = validCandidate();
  const explicitFile = path.join(directory, 'explicit-handoff.jsonl');
  await fs.writeFile(explicitFile, `${JSON.stringify(candidate)}\n`);
  await fs.writeFile(path.join(directory, `${DAY}.jsonl`), '{invalid}\n');

  const result = await readCandidateFile(explicitFile, DAY);
  assert.equal(result.ok, true);
  assert.equal(result.source_file, explicitFile);
  assert.equal(result.candidate_count, 1);
  assert.deepEqual(result.candidates, [candidate]);
});

test('reads multiple valid candidates', async (t) => {
  const candidates = [
    validCandidate(),
    validCandidate({ id: 'ce_223e4567-e89b-12d3-a456-426614174000' }),
  ];
  const { directory } = await fixture(t, candidates.map(JSON.stringify));
  const result = await readCandidates(directory, DAY);
  assert.equal(result.candidate_count, 2);
  assert.deepEqual(result.candidates, candidates);
});

for (const mode of ['planned', 'uncertain', 'conditional']) {
  test(`accepts ${mode} mode`, async (t) => {
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({ mode }))]);
    assert.equal((await readCandidates(directory, DAY)).ok, true);
  });
}

for (const type of ['supersedes', 'clarifies']) {
  test(`accepts ${type} relation`, async (t) => {
    const relation = { type, target_hint: 'earlier claim' };
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({ relation }))]);
    assert.equal((await readCandidates(directory, DAY)).ok, true);
  });
}

test('preserves Chinese, emoji, and escaped newline evidence', async (t) => {
  const candidate = validCandidate({ claim: '中文 🧪', evidence: '第一行\n第二行' });
  const { directory } = await fixture(t, [JSON.stringify(candidate)]);
  const result = await readCandidates(directory, DAY);
  assert.deepEqual(result.candidates[0], candidate);
});

test('accepts an uppercase canonical UUID', async (t) => {
  const id = 'ce_ABCDEF12-3456-7890-ABCD-EF1234567890';
  const { directory } = await fixture(t, [JSON.stringify(validCandidate({ id }))]);
  assert.equal((await readCandidates(directory, DAY)).ok, true);
});

for (const id of [
  'ce_second',
  '123e4567-e89b-12d3-a456-426614174000',
  'ce_123e4567-e89b-12d3-a456-42661417400',
  '',
  '   ',
  42,
]) {
  test(`rejects invalid candidate id ${JSON.stringify(id)}`, async (t) => {
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({ id }))]);
    const result = await readCandidates(directory, DAY);
    assert.equal(result.ok, false);
    assert.match(result.reason, /id/);
  });
}

for (const capturedAt of [
  '2026-08-25T02:40:57+08:00',
  '2026-08-25T02:40:57.697123+08:00',
]) {
  test(`accepts valid captured_at ${capturedAt}`, async (t) => {
    const candidate = validCandidate({ captured_at: capturedAt });
    const { directory } = await fixture(t, [JSON.stringify(candidate)]);
    assert.equal((await readCandidates(directory, DAY)).ok, true);
  });
}

for (const capturedAt of [
  '2026-02-30T02:40:57+08:00',
  '2026-08-25T02:40:57',
  '2026-08-25T02:40:57Z',
  '2026-08-25T02:40:57+09:00',
  'abc',
  '',
  '   ',
  42,
]) {
  test(`rejects invalid captured_at ${JSON.stringify(capturedAt)}`, async (t) => {
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({
      captured_at: capturedAt,
    }))]);
    const result = await readCandidates(directory, DAY);
    assert.equal(result.ok, false);
    assert.match(result.reason, /captured_at/);
  });
}

for (const field of ['claim', 'evidence', 'when', 'context']) {
  for (const value of ['', '   ']) {
    test(`rejects ${JSON.stringify(value)} for ${field}`, async (t) => {
      const { directory } = await fixture(t, [JSON.stringify(validCandidate({
        [field]: value,
      }))]);
      const result = await readCandidates(directory, DAY);
      assert.equal(result.ok, false);
      assert.match(result.reason, new RegExp(field));
    });
  }
}

for (const targetHint of ['', '   ']) {
  test(`rejects ${JSON.stringify(targetHint)} relation target_hint`, async (t) => {
    const relation = { type: 'clarifies', target_hint: targetHint };
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({ relation }))]);
    const result = await readCandidates(directory, DAY);
    assert.equal(result.ok, false);
    assert.match(result.reason, /target_hint/);
  });
}

test('validation preserves whitespace in meaningful string values', async (t) => {
  const candidate = validCandidate({
    claim: '  meaningful claim  ',
    evidence: '\tmeaningful evidence\t',
    when: '  later  ',
    context: '  project context  ',
    relation: { type: 'clarifies', target_hint: '  earlier claim  ' },
  });
  const { directory } = await fixture(t, [JSON.stringify(candidate)]);
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates[0], candidate);
});

test('invalid JSON fails the whole file with its line number', async (t) => {
  const { directory } = await fixture(t, [JSON.stringify(validCandidate()), '{bad']);
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'invalid_candidate_file');
  assert.equal(result.line, 2);
  assert.equal(result.candidates, undefined);
});

for (const field of ['id', 'captured_at', 'claim', 'evidence']) {
  test(`rejects missing ${field}`, async (t) => {
    const candidate = validCandidate();
    delete candidate[field];
    const { directory } = await fixture(t, [JSON.stringify(candidate)]);
    const result = await readCandidates(directory, DAY);
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(field));
  });
}

test('rejects an invalid mode', async (t) => {
  const { directory } = await fixture(t, [JSON.stringify(validCandidate({ mode: 'confirmed' }))]);
  assert.equal((await readCandidates(directory, DAY)).ok, false);
});

const invalidRelations = [
  null,
  {},
  { type: 'supersedes' },
  { target_hint: 'x' },
  { type: 'replaces', target_hint: 'x' },
  { type: 'clarifies', target_hint: 42 },
];

for (const [index, relation] of invalidRelations.entries()) {
  test(`rejects invalid relation variant ${index + 1}`, async (t) => {
    const { directory } = await fixture(t, [JSON.stringify(validCandidate({ relation }))]);
    assert.equal((await readCandidates(directory, DAY)).ok, false);
  });
}

test('rejects an extra candidate field', async (t) => {
  const { directory } = await fixture(t, [JSON.stringify(validCandidate({ extra: true }))]);
  assert.equal((await readCandidates(directory, DAY)).ok, false);
});

test('rejects an extra relation field', async (t) => {
  const relation = { type: 'clarifies', target_hint: 'x', extra: true };
  const { directory } = await fixture(t, [JSON.stringify(validCandidate({ relation }))]);
  assert.equal((await readCandidates(directory, DAY)).ok, false);
});

test('rejects a blank physical line in the middle', async (t) => {
  const line = JSON.stringify(validCandidate());
  const { directory } = await fixture(t, [line, '', line]);
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.line, 2);
});

test('accepts exactly one final newline', async (t) => {
  const { directory } = await fixture(t, [JSON.stringify(validCandidate())]);
  assert.equal((await readCandidates(directory, DAY)).ok, true);
});

test('rejects an additional trailing blank record', async (t) => {
  const { directory } = await fixture(t, [JSON.stringify(validCandidate())], '\n\n');
  const result = await readCandidates(directory, DAY);
  assert.equal(result.ok, false);
  assert.equal(result.line, 2);
});

test('does not modify file content', async (t) => {
  const { directory, file, content } = await fixture(t, [JSON.stringify(validCandidate())]);
  await readCandidates(directory, DAY);
  assert.equal(await fs.readFile(file, 'utf8'), content);
});

for (const logicalDay of ['2026-8-25', '2026-02-30', '../2026-08-25', '2026-08-25/../../x']) {
  test(`rejects invalid logical day ${logicalDay}`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const result = await readCandidates(directory, logicalDay);
    assert.equal(result.ok, false);
    assert.equal(result.error_code, 'invalid_logical_day');
    assert.equal(result.source_file, undefined);
  });
}

test('strict protocol regexes reject a logical day with trailing newline', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.equal((await readCandidates(directory, `${DAY}\n`)).ok, false);
});

test('constructs source path only from configured directory and valid day', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const result = await readCandidates(directory, DAY);
  assert.equal(result.source_file, path.join(directory, `${DAY}.jsonl`));
});

test('configuration prefers environment override', () => {
  assert.equal(getCandidateDirectory({ AUTOLOG_CANDIDATE_DIR: 'X:\\events' }), 'X:\\events');
});

test('configuration supplies an external handoff default', () => {
  assert.equal(
    getCandidateDirectory({}),
    path.join(os.homedir(), '.cyberboss', 'autolog-handoff', 'candidates', 'v1'),
  );
});
