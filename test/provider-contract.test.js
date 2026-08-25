'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { createProvider, isProvider } = require('../src/providers/provider-contract');

const FINGERPRINT = crypto.createHash('sha256').update('contract-test').digest('hex');
const REQUEST = {
  request_id: null,
  candidates: [],
  schema_version: 'dtp-proposal.v1',
  instructions: { version: 'instruction-v1' },
  constraints: { logical_day: '2026-08-25' },
};

function providerReturning(response) {
  return createProvider({
    provider: 'fake',
    model: 'fake-v1',
    config_fingerprint: FINGERPRINT,
    async generateStructured() { return response; },
  });
}

test('fake provider satisfies the function contract', async () => {
  const response = { proposal: { records: [] }, request_id: null };
  const provider = providerReturning(response);
  assert.equal(isProvider(provider), true);
  assert.deepEqual(await provider.generateStructured(REQUEST), response);
});

test('provider contract rejects deterministic metadata and provenance output', async () => {
  for (const forbidden of [
    { processing_key: 'pk_fake' },
    { records: [{ record_id: 'dr_fake' }] },
    { records: [{ sources: [] }] },
  ]) {
    const provider = providerReturning({ proposal: forbidden, request_id: 'req_test' });
    await assert.rejects(
      provider.generateStructured(REQUEST),
      (error) => error.code === 'invalid_provider_response'
        && error.message === 'provider response is invalid'
        && !Object.prototype.hasOwnProperty.call(error, 'stack'),
    );
  }
});

test('unknown implementation errors become a safe provider failure', async () => {
  const provider = createProvider({
    provider: 'fake', model: 'fake-v1', config_fingerprint: FINGERPRINT,
    async generateStructured() { throw new Error('secret implementation detail'); },
  });
  await assert.rejects(provider.generateStructured(REQUEST), (error) => (
    error.code === 'provider_failed'
      && error.message === 'provider operation failed'
      && JSON.stringify(error).includes('secret') === false
  ));
});
