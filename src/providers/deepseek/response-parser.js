'use strict';

const { createProviderError } = require('../provider-contract');
const { validateDeepSeekProposalShape } = require('./proposal-schema');

const JSON_FENCE = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i;

function parseDeepSeekResponse(text) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw createProviderError('provider_failed', 'provider response text is invalid');
  }
  const trimmed = text.trim();
  const fence = JSON_FENCE.exec(trimmed);
  const jsonText = fence ? fence[1].trim() : trimmed;
  let proposal;
  try {
    proposal = JSON.parse(jsonText);
  } catch {
    throw createProviderError('invalid_provider_response', 'provider response is not valid JSON');
  }
  if (!validateDeepSeekProposalShape(proposal)) {
    throw createProviderError('invalid_provider_response', 'provider proposal shape is invalid');
  }
  return proposal;
}

module.exports = { parseDeepSeekResponse };
