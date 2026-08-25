'use strict';

const { createProviderError } = require('./providers/provider-contract');

const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEFAULT_DEEPSEEK_TIMEOUT_MS = 300000;

function loadDeepSeekConfig(env = process.env) {
  const apiKey = env.DEEPSEEK_API_KEY;
  if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
    throw createProviderError('missing_api_key', 'DeepSeek API key is missing');
  }
  const model = env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL;
  const timeoutText = env.DEEPSEEK_TIMEOUT_MS;
  let timeoutMs = DEFAULT_DEEPSEEK_TIMEOUT_MS;
  if (timeoutText !== undefined) {
    if (typeof timeoutText !== 'string' || !/^[1-9]\d*$/.test(timeoutText)) {
      throw createProviderError('invalid_config', 'DeepSeek timeout configuration is invalid');
    }
    timeoutMs = Number(timeoutText);
    if (!Number.isSafeInteger(timeoutMs)) {
      throw createProviderError('invalid_config', 'DeepSeek timeout configuration is invalid');
    }
  }
  return { api_key: apiKey, model, timeout_ms: timeoutMs };
}

module.exports = {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_TIMEOUT_MS,
  loadDeepSeekConfig,
};
