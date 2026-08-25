'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { validateRouterInput } = require('../src/router/router-contract');

const ID = `dr_${'a'.repeat(64)}`;

function record(overrides = {}) {
  return {
    record_id: ID,
    kind: 'measurement',
    statement: '体重 60kg',
    retention: 'keep',
    retention_reason: 'tracked',
    source_candidate_ids: ['ce_123e4567-e89b-12d3-a456-426614174000'],
    mode: 'confirmed',
    time: { status: 'none', role: 'unspecified' },
    resolution: { kind: 'direct', status: 'resolved' },
    ...overrides,
  };
}

function packet(overrides = {}) {
  return { schema_version: 'dtp.v1', logical_day: '2026-08-25', records: [record()], ...overrides };
}

test('router contract accepts the closed Final DTP record shape', () => {
  assert.deepEqual(validateRouterInput(packet()), { ok: true });
});

test('router contract rejects missing metadata and non-array records', () => {
  const missingSchema = packet();
  delete missingSchema.schema_version;
  for (const value of [missingSchema, packet({ records: {} })]) {
    assert.equal(validateRouterInput(value).error_code, 'invalid_router_input');
  }
});

test('router contract rejects missing record IDs and statements', () => {
  for (const field of ['record_id', 'statement']) {
    const value = record();
    delete value[field];
    assert.equal(validateRouterInput(packet({ records: [value] })).error_code, 'invalid_router_input');
  }
});

test('router contract rejects AI-injected routing authority and module markers', () => {
  for (const extra of [
    { module_id: 'attacker' },
    { document: '../outside.md' },
    { statement: '体重 60kg <!-- /autolog:module -->' },
  ]) {
    assert.equal(
      validateRouterInput(packet({ records: [{ ...record(), ...extra }] })).error_code,
      'invalid_router_input',
    );
  }
});
