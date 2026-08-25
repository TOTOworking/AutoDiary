'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { validateCandidate } = require('../src/candidate-reader');
const {
  EXPORT_SCHEMA_VERSION, adaptCyberbossExport,
} = require('../src/adapters/cyberboss-candidate-adapter');

function source(overrides = {}) {
  return {
    export_schema_version: EXPORT_SCHEMA_VERSION,
    conversation_id: 'conversation-1',
    message_id: 'message-1',
    occurred_at: '2026-08-25T14:30:00+08:00',
    speaker: 'user',
    text: '今天饮水2000毫升。',
    context: null,
    ...overrides,
  };
}

function jsonl(records) { return `${records.map(JSON.stringify).join('\n')}\n`; }

test('adapts user messages without rewriting original text', () => {
  const text = '  今天饮水2000毫升。  ';
  const result = adaptCyberbossExport(jsonl([source({ text, context: '健康记录' })]));
  assert.equal(result.ok, true);
  assert.equal(result.candidate_count, 1);
  assert.equal(result.candidates[0].claim, text);
  assert.equal(result.candidates[0].evidence, text);
  assert.equal(result.candidates[0].context, '健康记录');
  assert.equal(Object.hasOwn(result.candidates[0], 'mode'), false);
  assert.equal(validateCandidate(result.candidates[0]), null);
  assert.deepEqual(JSON.parse(result.candidate_jsonl.trim()), result.candidates[0]);
});

test('rejects assistant, system, and unknown speakers safely', () => {
  for (const speaker of ['assistant', 'system', 'tool']) {
    const result = adaptCyberbossExport(jsonl([source({ speaker, text: 'private text' })]));
    assert.equal(result.error_code, 'unsupported_speaker');
    assert.equal(JSON.stringify(result).includes('private text'), false);
  }
});

test('rejects duplicate message identity', () => {
  const result = adaptCyberbossExport(jsonl([source(), source()]));
  assert.equal(result.error_code, 'duplicate_message_id');
});

test('same source identity deterministically produces the same Candidate ID', () => {
  const first = adaptCyberbossExport(jsonl([source()]));
  const second = adaptCyberbossExport(jsonl([source()]));
  assert.equal(first.candidates[0].id, second.candidates[0].id);
  assert.match(first.candidates[0].id, /^ce_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
});

test('detects changed text for a repeated message identity', () => {
  const result = adaptCyberbossExport(jsonl([
    source(), source({ text: 'changed private text' }),
  ]));
  assert.equal(result.error_code, 'source_changed');
  assert.equal(JSON.stringify(result).includes('changed private text'), false);
});

test('classifies only explicit planned, uncertain, and conditional language', () => {
  const cases = [
    ['我计划明天跑步', 'planned'],
    ['我可能明天跑步', 'uncertain'],
    ['如果下雨就不跑步', 'conditional'],
  ];
  for (const [text, mode] of cases) {
    const result = adaptCyberbossExport(jsonl([source({ text })]));
    assert.equal(result.candidates[0].mode, mode);
  }
});
