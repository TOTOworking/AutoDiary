'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDeepSeekProvider } = require('../src/providers/deepseek-provider');
const { isProvider } = require('../src/providers/provider-contract');

const SECRET = 'api-key-must-not-leak';
const ENDPOINT = 'https://api.deepseek.example/responses';
const REQUEST = {
  request_id: null,
  candidates: [],
  schema_version: 'dtp-proposal.v1',
  instructions: { version: 'instruction-v1' },
  constraints: { logical_day: '2026-08-25' },
};

test('DeepSeek skeleton accepts explicit config without network activity', () => {
  const provider = createDeepSeekProvider({
    model: 'deepseek-v4-flash', endpoint: ENDPOINT, api_key: SECRET,
  });
  assert.equal(isProvider(provider), true);
  assert.equal(provider.provider, 'deepseek');
  assert.equal(provider.model, 'deepseek-v4-flash');
  assert.match(provider.config_fingerprint, /^[0-9a-f]{64}$/);
});

test('DeepSeek skeleton rejects a missing model safely', () => {
  assert.throws(
    () => createDeepSeekProvider({ endpoint: ENDPOINT, api_key: SECRET }),
    (error) => error.code === 'provider_not_configured'
      && !JSON.stringify(error).includes(SECRET)
      && !JSON.stringify(error).includes(ENDPOINT),
  );
});

test('DeepSeek generation is stably not implemented and leaks no config', async () => {
  const provider = createDeepSeekProvider({
    model: 'deepseek-v4-flash', endpoint: ENDPOINT, api_key: SECRET,
  });
  await assert.rejects(provider.generateStructured(REQUEST), (error) => {
    const serialized = JSON.stringify(error);
    return error.code === 'provider_not_implemented'
      && error.message === 'DeepSeek provider is not implemented'
      && !Object.prototype.hasOwnProperty.call(error, 'stack')
      && !serialized.includes(SECRET)
      && !serialized.includes(ENDPOINT);
  });
});
