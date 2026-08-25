'use strict';

const {
  canonicalJson, isNonEmptyString, isPlainObject, sha256,
} = require('../protocol-utils');
const { createProvider, createProviderError, isProviderError } = require('./provider-contract');
const { DEEPSEEK_DTP_INSTRUCTIONS, buildDeepSeekPrompt } = require('./deepseek/prompt-builder');
const { DEEPSEEK_PROPOSAL_SCHEMA } = require('./deepseek/proposal-schema');
const { parseDeepSeekResponse } = require('./deepseek/response-parser');

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_RESPONSES_URL = `${DEEPSEEK_BASE_URL}/responses`;
const DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEFAULT_REASONING_EFFORT = 'high';
const DEFAULT_TIMEOUT_MS = 300000;
const DEFAULT_MAX_OUTPUT_TOKENS = 32768;
const REASONING_EFFORTS = new Set(['low', 'high', 'max']);

function safeError(code, message) {
  return createProviderError(code, message);
}

function validateConfig(config) {
  if (!isPlainObject(config)) throw safeError('invalid_config', 'DeepSeek configuration is invalid');
  const allowed = [
    'model', 'api_key', 'fetch_impl', 'timeout_ms', 'reasoning_effort', 'max_output_tokens',
  ];
  if (Object.keys(config).some((key) => !allowed.includes(key))) {
    throw safeError('invalid_config', 'DeepSeek configuration is invalid');
  }
  const model = config.model ?? DEEPSEEK_MODEL;
  const reasoningEffort = config.reasoning_effort ?? DEFAULT_REASONING_EFFORT;
  const timeoutMs = config.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const maxOutputTokens = config.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const fetchImpl = config.fetch_impl ?? globalThis.fetch;
  if (!isNonEmptyString(config.api_key)) {
    throw safeError('missing_api_key', 'DeepSeek API key is missing');
  }
  if (model !== DEEPSEEK_MODEL || !REASONING_EFFORTS.has(reasoningEffort)
      || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0
      || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0
      || typeof fetchImpl !== 'function') {
    throw safeError('invalid_config', 'DeepSeek configuration is invalid');
  }
  return { model, reasoningEffort, timeoutMs, maxOutputTokens, fetchImpl };
}

function createFingerprint(config) {
  const input = {
    adapter_version: 'deepseek-responses.v1',
    api_type: 'responses',
    endpoint: DEEPSEEK_RESPONSES_URL,
    model: config.model,
    reasoning_effort: config.reasoningEffort,
    max_output_tokens: config.maxOutputTokens,
    instruction_identity: `sha256:${sha256(Buffer.from(DEEPSEEK_DTP_INSTRUCTIONS, 'utf8'))}`,
    proposal_schema_identity: `sha256:${sha256(Buffer.from(
      canonicalJson(DEEPSEEK_PROPOSAL_SCHEMA), 'utf8',
    ))}`,
  };
  return sha256(Buffer.from(canonicalJson(input), 'utf8'));
}

function httpError(status) {
  if (status === 401) return safeError('authentication_failed', 'DeepSeek authentication failed');
  if (status === 402) return safeError('insufficient_balance', 'DeepSeek balance is insufficient');
  if (status === 429) return safeError('rate_limited', 'DeepSeek rate limit reached');
  if (status === 500 || status === 503) return safeError('service_error', 'DeepSeek service failed');
  return safeError('http_error', 'DeepSeek HTTP request failed');
}

function extractOutput(envelope) {
  if (!isPlainObject(envelope) || envelope.object !== 'response'
      || !isNonEmptyString(envelope.id) || envelope.model !== DEEPSEEK_MODEL
      || !Array.isArray(envelope.output)) {
    throw safeError('invalid_response', 'DeepSeek response is invalid');
  }
  if (envelope.status === 'incomplete') {
    throw safeError('incomplete_response', 'DeepSeek response is incomplete');
  }
  if (envelope.status !== 'completed') {
    throw safeError('invalid_response', 'DeepSeek response is invalid');
  }
  const messages = [];
  for (const item of envelope.output) {
    if (!isPlainObject(item) || !['reasoning', 'message'].includes(item.type)) {
      throw safeError('invalid_response', 'DeepSeek response output is invalid');
    }
    if (item.type === 'message') messages.push(item);
  }
  if (messages.length !== 1) throw safeError('invalid_response', 'DeepSeek response output is invalid');
  const message = messages[0];
  if (message.status !== undefined && message.status !== 'completed'
      || message.role !== 'assistant' || !Array.isArray(message.content)) {
    throw safeError('invalid_response', 'DeepSeek response output is invalid');
  }
  const outputTexts = message.content.filter((item) => (
    isPlainObject(item) && item.type === 'output_text'
  ));
  const hasForbiddenContent = message.content.some((item) => (
    !isPlainObject(item)
    || typeof item.type !== 'string'
    || item.type.includes('function')
    || item.type.includes('tool')
  ));
  if (hasForbiddenContent || outputTexts.length !== 1
      || !isNonEmptyString(outputTexts[0].text)) {
    throw safeError('invalid_response', 'DeepSeek response output is invalid');
  }
  return { id: envelope.id, text: outputTexts[0].text };
}

async function requestDeepSeek(config, request) {
  const prompt = buildDeepSeekPrompt(request);
  const body = {
    model: config.model,
    instructions: prompt.instructions,
    input: prompt.input,
    reasoning: { effort: config.reasoningEffort },
    max_output_tokens: config.maxOutputTokens,
    text: { format: { type: 'json_schema', name: 'dtp_proposal_v1', schema: DEEPSEEK_PROPOSAL_SCHEMA } },
    stream: false,
  };
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(safeError('timeout', 'DeepSeek request timed out'));
    }, config.timeoutMs);
  });
  const operation = async () => {
    let response;
    try {
      response = await config.fetchImpl(DEEPSEEK_RESPONSES_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal,
      });
    } catch (error) {
      if (isProviderError(error)) throw error;
      throw safeError('network_error', 'DeepSeek network request failed');
    }
    if (!response || !Number.isSafeInteger(response.status)) {
      throw safeError('invalid_response', 'DeepSeek response is invalid');
    }
    if (response.status < 200 || response.status >= 300) throw httpError(response.status);
    let envelope;
    try {
      envelope = await response.json();
    } catch {
      throw safeError('invalid_response', 'DeepSeek response is invalid');
    }
    const output = extractOutput(envelope);
    let proposal;
    try {
      proposal = parseDeepSeekResponse(output.text);
    } catch {
      throw safeError('invalid_structured_output', 'DeepSeek structured output is invalid');
    }
    return { proposal, request_id: output.id };
  };
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function createDeepSeekProvider(config) {
  const validated = validateConfig(config);
  const runtime = { ...validated, apiKey: config.api_key };
  return createProvider({
    provider: 'deepseek',
    model: validated.model,
    config_fingerprint: createFingerprint(validated),
    generateStructured(request) { return requestDeepSeek(runtime, request); },
  });
}

module.exports = {
  DEEPSEEK_BASE_URL,
  DEEPSEEK_MODEL,
  DEEPSEEK_RESPONSES_URL,
  createDeepSeekProvider,
};
