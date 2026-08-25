'use strict';

const {
  hasExactFields,
  isNonEmptyString,
  isPlainObject,
  isSha256,
} = require('../protocol-utils');

const PROVIDER_ERROR_CODES = new Set([
  'provider_not_configured',
  'provider_not_implemented',
  'provider_failed',
  'invalid_provider_response',
  'missing_api_key',
  'invalid_config',
  'timeout',
  'network_error',
  'authentication_failed',
  'insufficient_balance',
  'rate_limited',
  'http_error',
  'service_error',
  'invalid_response',
  'incomplete_response',
  'invalid_structured_output',
]);
const FORBIDDEN_OUTPUT_FIELDS = new Set([
  'processing_key', 'record_id', 'sources', 'source_snapshot', 'source_snapshots',
  'provenance', 'mode', 'generated_at', 'run_id', 'final_metadata', 'input', 'generation',
]);
const providers = new WeakSet();

function createProviderError(code, message) {
  const safeCode = PROVIDER_ERROR_CODES.has(code) ? code : 'provider_failed';
  const safeMessage = isNonEmptyString(message) ? message : 'provider operation failed';
  return Object.freeze({ code: safeCode, message: safeMessage });
}

function isProviderError(value) {
  return hasExactFields(value, ['code', 'message'])
    && PROVIDER_ERROR_CODES.has(value.code)
    && isNonEmptyString(value.message);
}

function validateProviderRequest(request) {
  return hasExactFields(request, [
    'request_id', 'candidates', 'schema_version', 'instructions', 'constraints',
  ])
    && (request.request_id === null || isNonEmptyString(request.request_id))
    && Array.isArray(request.candidates)
    && isNonEmptyString(request.schema_version)
    && isPlainObject(request.instructions)
    && isPlainObject(request.constraints);
}

function containsForbiddenOutput(value) {
  if (Array.isArray(value)) return value.some(containsForbiddenOutput);
  if (!isPlainObject(value)) return false;
  return Object.entries(value).some(([key, nested]) => (
    FORBIDDEN_OUTPUT_FIELDS.has(key) || containsForbiddenOutput(nested)
  ));
}

function validateProviderResponse(response) {
  return hasExactFields(response, ['proposal', 'request_id'])
    && isPlainObject(response.proposal)
    && (response.request_id === null || isNonEmptyString(response.request_id))
    && !containsForbiddenOutput(response.proposal);
}

function createProvider(implementation) {
  if (!implementation || !isNonEmptyString(implementation.provider)
      || !isNonEmptyString(implementation.model)
      || !isSha256(implementation.config_fingerprint)
      || typeof implementation.generateStructured !== 'function') {
    throw createProviderError('provider_not_configured', 'provider configuration is invalid');
  }
  const provider = {
    provider: implementation.provider,
    model: implementation.model,
    config_fingerprint: implementation.config_fingerprint,
    async generateStructured(request) {
      if (!validateProviderRequest(request)) {
        throw createProviderError('provider_failed', 'provider request is invalid');
      }
      let response;
      try {
        response = await implementation.generateStructured(request);
      } catch (error) {
        throw isProviderError(error)
          ? error : createProviderError('provider_failed', 'provider operation failed');
      }
      if (!validateProviderResponse(response)) {
        throw createProviderError('invalid_provider_response', 'provider response is invalid');
      }
      return response;
    },
  };
  providers.add(provider);
  return provider;
}

function isProvider(value) {
  return value !== null && typeof value === 'object' && providers.has(value);
}

module.exports = {
  createProvider,
  createProviderError,
  isProvider,
  isProviderError,
  validateProviderRequest,
  validateProviderResponse,
};
