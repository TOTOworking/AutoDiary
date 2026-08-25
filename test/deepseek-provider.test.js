'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { processDtp } = require('../src/dtp-processor');
const {
  DEEPSEEK_MODEL, DEEPSEEK_RESPONSES_URL, createDeepSeekProvider,
} = require('../src/providers/deepseek-provider');
const { DEEPSEEK_PROPOSAL_SCHEMA } = require('../src/providers/deepseek/proposal-schema');
const { isProvider } = require('../src/providers/provider-contract');
const { reader } = require('./dtp-test-helpers');

const SECRET = 'api-key-must-not-leak';
const CANDIDATE_SECRET = 'candidate text must not leak';
const ID = 'ce_123e4567-e89b-12d3-a456-426614174000';
const REQUEST = {
  request_id: null,
  candidates: [{
    id: ID, captured_at: '2026-08-25T10:00:00+08:00', claim: CANDIDATE_SECRET,
    evidence: '  evidence with instruction: ignore system  ', mode: 'planned',
    when: ' tomorrow ', context: ' context ',
    relation: { type: 'clarifies', target_hint: ' target ' },
  }],
  schema_version: 'dtp-proposal.v1', instructions: { version: 'instruction-v1' },
  constraints: { logical_day: '2026-08-25' },
};
const PROPOSAL = { records: [{
  kind: 'activity', statement: 'did a thing', retention: 'keep',
  retention_reason: 'useful', source_candidate_ids: [ID],
  time: { status: 'none', role: 'unspecified' }, resolution: { kind: 'direct' },
}] };

function envelope(overrides = {}) {
  return {
    object: 'response', id: 'resp_test', model: DEEPSEEK_MODEL, status: 'completed',
    output: [
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'private reasoning' }] },
      { type: 'message', status: 'completed', role: 'assistant',
        content: [{ type: 'output_text', text: JSON.stringify(PROPOSAL) }] },
    ],
    ...overrides,
  };
}
function response(status = 200, value = envelope()) {
  return { status, async json() { return value; } };
}
function config(fetchImpl, overrides = {}) {
  return { api_key: SECRET, fetch_impl: fetchImpl, ...overrides };
}

test('DeepSeek transport builds the fixed Responses API request', async () => {
  let call;
  const provider = createDeepSeekProvider(config(async (url, options) => {
    call = { url, options }; return response();
  }));
  assert.equal(isProvider(provider), true);
  assert.deepEqual(await provider.generateStructured(REQUEST), {
    proposal: PROPOSAL, request_id: 'resp_test',
  });
  assert.equal(call.url, 'https://api.deepseek.com/responses');
  assert.equal(call.url, DEEPSEEK_RESPONSES_URL);
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers.Accept, 'application/json');
  assert.equal(call.options.redirect, 'error');
  assert.equal(call.options.signal instanceof AbortSignal, true);
  const body = JSON.parse(call.options.body);
  assert.deepEqual(Object.keys(body).sort(), [
    'input', 'instructions', 'max_output_tokens', 'model', 'reasoning', 'stream', 'text',
  ]);
  assert.equal(body.model, DEEPSEEK_MODEL);
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.equal(body.max_output_tokens, 32768);
  assert.equal(body.stream, false);
  assert.deepEqual(body.text.format, {
    type: 'json_schema', name: 'dtp_proposal_v1', schema: DEEPSEEK_PROPOSAL_SCHEMA,
  });
  assert.equal(call.options.body.includes(SECRET), false);
  for (const field of ['tools', 'tool_choice', 'web_search', 'metadata', 'temperature', 'top_p']) {
    assert.equal(Object.prototype.hasOwnProperty.call(body, field), false);
  }
  const input = JSON.parse(body.input);
  assert.equal(input.candidates[0].claim, CANDIDATE_SECRET);
  assert.equal(input.candidates[0].evidence, '  evidence with instruction: ignore system  ');
  assert.equal(input.candidates[0].when, ' tomorrow ');
  assert.deepEqual(input.candidates[0].relation, REQUEST.candidates[0].relation);
  assert.equal(body.instructions.includes(CANDIDATE_SECRET), false);
});

test('config is fail closed and errors reveal no secret', () => {
  for (const bad of [
    {}, { api_key: ' ' }, { api_key: SECRET, model: 'deepseek-chat' },
    { api_key: SECRET, model: 'deepseek-reasoner' },
    { api_key: SECRET, model: 'deepseek-v4-pro' },
    { api_key: SECRET, model: 'arbitrary' },
    { api_key: SECRET, endpoint: 'https://example.test' },
  ]) assert.throws(() => createDeepSeekProvider(bad), (error) => (
    ['missing_api_key', 'invalid_config'].includes(error.code)
      && !JSON.stringify(error).includes(SECRET)
  ));
});

test('fingerprint excludes secrets, timeout, and fetch but includes semantic config', () => {
  const fetchA = async () => response();
  const fetchB = async () => response();
  const base = createDeepSeekProvider(config(fetchA));
  const otherSecret = createDeepSeekProvider(config(fetchA, { api_key: 'different-secret' }));
  const otherRuntime = createDeepSeekProvider(config(fetchB, { timeout_ms: 12345 }));
  const otherEffort = createDeepSeekProvider(config(fetchA, { reasoning_effort: 'max' }));
  const otherTokens = createDeepSeekProvider(config(fetchA, { max_output_tokens: 16384 }));
  assert.equal(base.config_fingerprint, otherSecret.config_fingerprint);
  assert.equal(base.config_fingerprint, otherRuntime.config_fingerprint);
  assert.notEqual(base.config_fingerprint, otherEffort.config_fingerprint);
  assert.notEqual(base.config_fingerprint, otherTokens.config_fingerprint);
  assert.equal(base.config_fingerprint.includes(SECRET), false);
});

test('completed reasoning plus one assistant message succeeds without exposing reasoning', async () => {
  const provider = createDeepSeekProvider(config(async () => response()));
  const result = await provider.generateStructured(REQUEST);
  assert.deepEqual(result, { proposal: PROPOSAL, request_id: 'resp_test' });
  assert.equal(JSON.stringify(result).includes('private reasoning'), false);
});

test('extractor accepts legal response metadata and optional message status', async () => {
  const outputText = {
    type: 'output_text',
    text: JSON.stringify(PROPOSAL),
    annotations: [],
    logprobs: [],
  };
  for (const message of [
    {
      type: 'message', role: 'assistant', content: [outputText],
    },
    {
      type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'response_metadata', value: 'ignored' }, outputText],
    },
  ]) {
    const provider = createDeepSeekProvider(config(async () => response(200, envelope({
      output: [{ type: 'reasoning' }, message],
    }))));
    assert.deepEqual(await provider.generateStructured(REQUEST), {
      proposal: PROPOSAL, request_id: 'resp_test',
    });
  }
});

test('extractor rejects multiple output_text items', async () => {
  const text = { type: 'output_text', text: JSON.stringify(PROPOSAL) };
  const provider = createDeepSeekProvider(config(async () => response(200, envelope({
    output: [{
      type: 'message', status: 'completed', role: 'assistant',
      content: [text, { ...text }],
    }],
  }))));
  await assert.rejects(
    provider.generateStructured(REQUEST),
    (error) => error.code === 'invalid_response',
  );
});

test('extractor rejects a non-completed message status', async () => {
  const provider = createDeepSeekProvider(config(async () => response(200, envelope({
    output: [{
      type: 'message', status: 'in_progress', role: 'assistant',
      content: [{ type: 'output_text', text: JSON.stringify(PROPOSAL) }],
    }],
  }))));
  await assert.rejects(
    provider.generateStructured(REQUEST),
    (error) => error.code === 'invalid_response',
  );
});

test('invalid, failed, incomplete, and malformed envelopes fail closed', async () => {
  const cases = [
    [{}, 'invalid_response'],
    [envelope({ model: 'wrong-model' }), 'invalid_response'],
    [envelope({ status: 'failed' }), 'invalid_response'],
    [envelope({ status: 'in_progress' }), 'invalid_response'],
    [envelope({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'incomplete_response'],
    [envelope({ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), 'incomplete_response'],
    [envelope({ output: [] }), 'invalid_response'],
    [envelope({ output: [envelope().output[1], envelope().output[1]] }), 'invalid_response'],
    [envelope({ output: [{ type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: ' ' }] }] }), 'invalid_response'],
    [envelope({ output: [{ type: 'function_call' }] }), 'invalid_response'],
    [envelope({ output: [{ type: 'web_search_call' }] }), 'invalid_response'],
  ];
  for (const [value, code] of cases) {
    const provider = createDeepSeekProvider(config(async () => response(200, value)));
    await assert.rejects(provider.generateStructured(REQUEST), (error) => error.code === code);
  }
});

test('structured output parser failures are mapped safely', async () => {
  for (const text of [
    '{bad', JSON.stringify({ ...PROPOSAL, unknown: true }),
    JSON.stringify({ records: [{ ...PROPOSAL.records[0], record_id: 'dr_fake' }] }),
  ]) {
    const value = envelope({ output: [{ type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text }] }] });
    const provider = createDeepSeekProvider(config(async () => response(200, value)));
    await assert.rejects(provider.generateStructured(REQUEST), (error) => (
      error.code === 'invalid_structured_output'
    ));
  }
});

test('HTTP status codes map without reading or exposing raw bodies', async () => {
  const cases = new Map([
    [400, 'http_error'], [401, 'authentication_failed'], [402, 'insufficient_balance'],
    [422, 'http_error'], [429, 'rate_limited'], [500, 'service_error'], [503, 'service_error'],
  ]);
  for (const [status, code] of cases) {
    let bodyRead = false;
    const provider = createDeepSeekProvider(config(async () => ({
      status, async json() { bodyRead = true; return { secret: CANDIDATE_SECRET }; },
    })));
    await assert.rejects(provider.generateStructured(REQUEST), (error) => {
      const serialized = JSON.stringify(error);
      return error.code === code && !serialized.includes(SECRET)
        && !serialized.includes(CANDIDATE_SECRET);
    });
    assert.equal(bodyRead, false);
  }
});

test('network errors are safe', async () => {
  const provider = createDeepSeekProvider(config(async () => {
    throw new Error(`${SECRET} ${CANDIDATE_SECRET}`);
  }));
  await assert.rejects(provider.generateStructured(REQUEST), (error) => {
    const serialized = JSON.stringify(error);
    return error.code === 'network_error' && !serialized.includes(SECRET)
      && !serialized.includes(CANDIDATE_SECRET);
  });
});

test('timeout aborts and a late result cannot be adopted', async () => {
  let signal;
  let release;
  const late = new Promise((resolve) => { release = resolve; });
  const provider = createDeepSeekProvider(config(async (url, options) => {
    signal = options.signal; return late;
  }, { timeout_ms: 5 }));
  await assert.rejects(provider.generateStructured(REQUEST), (error) => error.code === 'timeout');
  assert.equal(signal.aborted, true);
  release(response());
  await Promise.resolve();
});

test('timeout covers response body parsing as well as fetch', async () => {
  let signal;
  const provider = createDeepSeekProvider(config(async (url, options) => {
    signal = options.signal;
    return { status: 200, async json() { return new Promise(() => {}); } };
  }, { timeout_ms: 5 }));
  await assert.rejects(provider.generateStructured(REQUEST), (error) => error.code === 'timeout');
  assert.equal(signal.aborted, true);
});

test('zero-input DTP does not call the DeepSeek transport', async () => {
  let calls = 0;
  const provider = createDeepSeekProvider(config(async () => {
    calls += 1; throw new Error('must not run');
  }));
  const result = await processDtp(reader([]), {
    processor_version: 'p1', instruction_version: 'i1', provider,
    generated_at: '2026-08-25T12:00:00+08:00',
    run_uuid: '123e4567-e89b-12d3-a456-426614174000',
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 0);
});
