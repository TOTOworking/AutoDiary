'use strict';

const crypto = require('node:crypto');
const { createProvider } = require('../../src/providers/provider-contract');

class FakeDtpProvider {
  constructor(proposal, options = {}) {
    const state = { call_count: 0, requests: [] };
    const provider = createProvider({
      provider: options.provider || 'fake',
      model: options.model || 'fake-v1',
      config_fingerprint: options.config_fingerprint
        || crypto.createHash('sha256').update('fake').digest('hex'),
      async generateStructured(request) {
        state.call_count += 1;
        state.requests.push(request);
        if (options.error) throw options.error;
        return { proposal, request_id: options.request_id ?? 'req_test' };
      },
    });
    Object.defineProperties(provider, {
      call_count: { get: () => state.call_count },
      requests: { get: () => state.requests },
    });
    return provider;
  }
}

module.exports = { FakeDtpProvider };
