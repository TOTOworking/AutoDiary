'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_TIMEOUT_MS,
  loadDeepSeekConfig,
} = require('../src/config-loader');

test('DeepSeek config requires an API key without exposing secrets', () => {
  for (const env of [{}, { DEEPSEEK_API_KEY: '   ' }]) {
    assert.throws(() => loadDeepSeekConfig(env), (error) => {
      assert.equal(error.code, 'missing_api_key');
      assert.equal(error.message.includes('super-secret'), false);
      return true;
    });
  }
});

test('DeepSeek config applies defaults and parses supported overrides', () => {
  assert.deepEqual(loadDeepSeekConfig({ DEEPSEEK_API_KEY: 'secret' }), {
    api_key: 'secret', model: DEFAULT_DEEPSEEK_MODEL, timeout_ms: DEFAULT_DEEPSEEK_TIMEOUT_MS,
  });
  assert.deepEqual(loadDeepSeekConfig({
    DEEPSEEK_API_KEY: 'secret',
    DEEPSEEK_MODEL: 'deepseek-v4-flash',
    DEEPSEEK_TIMEOUT_MS: '12345',
  }), { api_key: 'secret', model: 'deepseek-v4-flash', timeout_ms: 12345 });
});

test('DeepSeek config rejects invalid timeout values safely', () => {
  for (const value of ['0', '-1', '1.5', 'abc', '9007199254740992']) {
    assert.throws(
      () => loadDeepSeekConfig({ DEEPSEEK_API_KEY: 'super-secret', DEEPSEEK_TIMEOUT_MS: value }),
      (error) => error.code === 'invalid_config' && !error.message.includes('super-secret'),
    );
  }
});
