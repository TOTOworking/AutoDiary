'use strict';

const { createHash } = require('node:crypto');
const { canonicalJson, isNonEmptyString } = require('../protocol-utils');
const { createProvider, createProviderError } = require('./provider-contract');

function createDeepSeekProvider(config) {
  if (!config || !isNonEmptyString(config.model)
      || !isNonEmptyString(config.endpoint)
      || !(config.api_key === undefined || typeof config.api_key === 'string')) {
    throw createProviderError('provider_not_configured', 'DeepSeek provider configuration is invalid');
  }
  const configFingerprint = createHash('sha256').update(canonicalJson({
    adapter_version: 'deepseek-provider-skeleton.v1',
    endpoint: config.endpoint,
    model: config.model,
  })).digest('hex');
  return createProvider({
    provider: 'deepseek',
    model: config.model,
    config_fingerprint: configFingerprint,
    async generateStructured() {
      throw createProviderError(
        'provider_not_implemented',
        'DeepSeek provider is not implemented',
      );
    },
  });
}

module.exports = { createDeepSeekProvider };
