'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildDeepSeekPrompt } = require('../src/providers/deepseek/prompt-builder');
const {
  CANDIDATE_ID_PATTERN,
  DEEPSEEK_PROPOSAL_SCHEMA,
} = require('../src/providers/deepseek/proposal-schema');
const { parseDeepSeekResponse } = require('../src/providers/deepseek/response-parser');

const ID = 'ce_123e4567-e89b-02d3-0456-426614174000';
const REQUEST = {
  request_id: null,
  candidates: [{ id: ID, claim: 'claim', evidence: 'evidence' }],
  schema_version: 'dtp-proposal.v1',
  instructions: { version: 'instruction-v1' },
  constraints: { logical_day: '2026-08-25' },
};
function proposal(overrides = {}) {
  return {
    records: [{
      kind: 'activity', statement: 'did a thing', retention: 'keep',
      retention_reason: 'useful', source_candidate_ids: [ID],
      time: { status: 'none', role: 'unspecified' },
      resolution: { kind: 'direct' }, ...overrides,
    }],
  };
}

test('prompt builder emits bounded instructions and the semantic request', () => {
  const prompt = buildDeepSeekPrompt(REQUEST);
  for (const term of ['record_id', 'processing_key', 'provenance', 'JSON only']) {
    assert.equal(prompt.instructions.includes(term), true);
  }
  const input = JSON.parse(prompt.input);
  assert.equal(input.candidates[0].id, ID);
  assert.equal(input.candidates[0].mode, 'confirmed');
  assert.equal(input.candidates[0].when, null);
  assert.equal(input.logical_day, '2026-08-25');
});

test('proposal schema is closed and uses the Candidate V1 UUID structure', () => {
  assert.equal(DEEPSEEK_PROPOSAL_SCHEMA.additionalProperties, false);
  assert.equal(CANDIDATE_ID_PATTERN, '^ce_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
  assert.match(ID, new RegExp(CANDIDATE_ID_PATTERN));
});

test('response parser accepts plain and fenced proposal JSON', () => {
  const value = proposal();
  assert.deepEqual(parseDeepSeekResponse(JSON.stringify(value)), value);
  assert.deepEqual(parseDeepSeekResponse(`\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n`), value);
});

test('response parser rejects malformed JSON with a stable error', () => {
  assert.throws(() => parseDeepSeekResponse('{bad'), (error) => (
    error.code === 'invalid_provider_response'
      && error.message === 'provider response is not valid JSON'
  ));
});

test('response parser rejects forbidden, unknown, and provenance fields', () => {
  for (const value of [
    proposal({ record_id: 'dr_fake' }),
    { ...proposal(), unknown: true },
    proposal({ sources: [{ captured_at: '2026-08-25T10:00:00+08:00' }] }),
    proposal({ processing_key: 'pk_fake' }),
    proposal({ provider: 'deepseek' }),
  ]) assert.throws(() => parseDeepSeekResponse(JSON.stringify(value)), (error) => (
    error.code === 'invalid_provider_response'
      && error.message === 'provider proposal shape is invalid'
  ));
});
