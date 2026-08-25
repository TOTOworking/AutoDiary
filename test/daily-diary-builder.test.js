'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { buildDailyDiary } = require('../src/diary/daily-diary-builder');
const {
  SCHEMA_VERSION,
  validateDiaryOutput,
  validateReaderResult,
} = require('../src/diary/diary-contract');

const DAY = '2026-08-25';
const HASH = 'a'.repeat(64);

function candidate(id, capturedAt, claim, extra = {}) {
  return {
    id,
    captured_at: capturedAt,
    claim,
    evidence: `evidence for ${id}`,
    ...extra,
  };
}

function readerResult(candidates, overrides = {}) {
  return {
    ok: true,
    logical_day: DAY,
    source_file: 'C:\\handoff\\2026-08-25.jsonl',
    source_status: candidates.length === 0 ? 'empty' : 'present',
    source_sha256: HASH,
    candidate_count: candidates.length,
    candidates,
    ...overrides,
  };
}

test('builds pure timeline Markdown sorted by captured_at', () => {
  const input = readerResult([
    candidate(
      'ce_223e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T21:10:00+08:00',
      '明天打算去跑步。',
      { mode: 'planned' },
    ),
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T09:05:00+08:00',
      '今天喝了两升多的水。',
    ),
  ]);

  assert.deepEqual(buildDailyDiary(input), {
    ok: true,
    schema_version: SCHEMA_VERSION,
    logical_day: DAY,
    candidate_count: 2,
    markdown: [
      '# 2026-08-25',
      '',
      '- 09:05 今天喝了两升多的水。',
      '- 21:10 明天打算去跑步。',
      '',
    ].join('\n'),
  });
});

test('preserves source order when captured_at values are equal', () => {
  const capturedAt = '2026-08-25T10:00:00.123+08:00';
  const input = readerResult([
    candidate('ce_123e4567-e89b-12d3-a456-426614174000', capturedAt, '第一条。'),
    candidate('ce_223e4567-e89b-12d3-a456-426614174000', capturedAt, '第二条。'),
  ]);

  const result = buildDailyDiary(input);
  assert.ok(result.markdown.indexOf('第一条。') < result.markdown.indexOf('第二条。'));
});

test('does not rewrite claims or render evidence, modes, classifications, or tags', () => {
  const claim = '  冰箱应该还有五六个鸡蛋。  ';
  const input = readerResult([
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T11:30:00+08:00',
      claim,
      {
        evidence: '不要进入正文的证据',
        mode: 'uncertain',
        context: '不要生成分类',
      },
    ),
  ]);

  const result = buildDailyDiary(input);
  assert.equal(result.markdown.includes(claim), true);
  assert.equal(result.markdown.includes('不要进入正文的证据'), false);
  assert.equal(result.markdown.includes('uncertain'), false);
  assert.equal(result.markdown.includes('#健康'), false);
  assert.equal(result.markdown.includes('暂无记录'), false);
});

test('empty Candidate input emits a heading with an empty body', () => {
  const result = buildDailyDiary(readerResult([]));
  assert.equal(result.markdown, '# 2026-08-25\n');
  assert.equal(result.candidate_count, 0);
});

test('missing Candidate source also emits a heading with an empty body', () => {
  const input = readerResult([], {
    source_status: 'missing',
    source_sha256: null,
  });
  assert.equal(buildDailyDiary(input).markdown, '# 2026-08-25\n');
});

test('same input produces the same output without mutation', () => {
  const input = readerResult([
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T12:00:00+08:00',
      '吃了午饭。',
    ),
  ]);
  const snapshot = structuredClone(input);

  assert.deepEqual(buildDailyDiary(input), buildDailyDiary(input));
  assert.deepEqual(input, snapshot);
});

test('rejects values that are not successful validated Reader results', () => {
  for (const input of [
    null,
    { logical_day: DAY, candidates: [] },
    readerResult([], { ok: false }),
    readerResult([], { candidate_count: 1 }),
    readerResult([
      candidate('bad-id', '2026-08-25T12:00:00+08:00', '无效。'),
    ]),
  ]) {
    const result = buildDailyDiary(input);
    assert.equal(result.ok, false);
    assert.equal(result.error_code, 'invalid_diary_input');
  }
});

test('contract validates Reader input and builder output', () => {
  const input = readerResult([
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T12:00:00+08:00',
      '完成实现。',
    ),
  ]);
  const output = buildDailyDiary(input);

  assert.equal(validateReaderResult(input), null);
  assert.equal(validateDiaryOutput(output), true);
});
