'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { processDtp } = require('../src/dtp-processor');
const { validateFinalDtp } = require('../src/dtp-validator');
const { canonicalJson, sha256 } = require('../src/protocol-utils');
const { FakeDtpProvider } = require('./helpers/fake-dtp-provider');
const { candidate, reader, record } = require('./dtp-test-helpers');

const CONFIG = { processor_version: 'p1', instruction_version: 'i1', generated_at: '2026-08-25T12:00:00+08:00', run_uuid: '123e4567-e89b-12d3-a456-426614174000' };
function clone(value) { return structuredClone(value); }
function validationContext(provider = null, overrides = {}) {
  return {
    processor_version: CONFIG.processor_version,
    instruction_version: CONFIG.instruction_version,
    generation_profile: provider ? {
      provider: provider.provider,
      model: provider.model,
      config_fingerprint: provider.config_fingerprint,
    } : null,
    ...overrides,
  };
}
async function validFixture(candidates = [candidate()]) {
  const r = reader(candidates);
  const provider = new FakeDtpProvider({ records: [record(candidates.map((c) => c.id))] });
  const result = await processDtp(r, { ...CONFIG, provider });
  assert.equal(result.ok, true);
  return { packet: result.packet, reader: r, context: validationContext(provider) };
}

test('program packet passes independent validation', async () => {
  const value = await validFixture();
  assert.deepEqual(validateFinalDtp(value.packet, value.reader, value.context), { ok: true });
});

test('top-level metadata is required, closed, and strictly formatted', async () => {
  const { packet, reader: r, context } = await validFixture();
  for (const mutate of [
    (p) => { delete p.processor_version; }, (p) => { p.extra = true; },
    (p) => { p.run_id = 'run_bad\n'; }, (p) => { p.processing_key = `pk_${'A'.repeat(64)}`; },
    (p) => { p.generated_at = '2026-08-25T12:00:00Z'; },
  ]) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r, context).ok, false); }
});

test('input and generation consistency are enforced', async () => {
  const { packet, reader: r, context } = await validFixture();
  for (const mutate of [
    (p) => { p.input.candidate_count = 2; }, (p) => { p.input.extra = true; },
    (p) => { p.input.source_sha256 = null; }, (p) => { p.generation.provider = null; },
    (p) => { p.generation.extra = true; },
  ]) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r, context).ok, false); }
});

test('source snapshot requires exact order, cardinality, and original values', async () => {
  const cs = [candidate(0, { mode: 'planned', when: 'later', context: 'ctx', relation: { type: 'clarifies', target_hint: 'x' } }), candidate(1, { mode: 'planned' })];
  const { packet, reader: r, context } = await validFixture(cs);
  const reordered = clone(packet);
  reordered.sources[0].relation = { target_hint: 'x', type: 'clarifies' };
  assert.equal(validateFinalDtp(reordered, r, context).ok, true);
  const mutations = [
    (p) => { p.sources.pop(); }, (p) => { p.sources.push(clone(p.sources[0])); },
    (p) => { p.sources.reverse(); }, (p) => { p.sources[0].claim += 'x'; },
    (p) => { p.sources[0].evidence += 'x'; }, (p) => { p.sources[0].mode = null; },
    (p) => { p.sources[0].when = null; }, (p) => { p.sources[0].context = null; },
    (p) => { p.sources[0].relation.target_hint = 'y'; }, (p) => { p.sources[0].extra = true; },
  ];
  for (const mutate of mutations) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r, context).ok, false); }
});

test('record IDs, coverage, mode, resolution, retention, and time are revalidated', async () => {
  const { packet, reader: r, context } = await validFixture();
  const mutations = [
    (p) => { p.records[0].record_id = 'dr_bad'; },
    (p) => { p.records[0].record_id = `dr_${'a'.repeat(64)}`; },
    (p) => { p.records.push(clone(p.records[0])); },
    (p) => { p.records[0].source_candidate_ids = []; },
    (p) => { p.records[0].source_candidate_ids = ['ce_423e4567-e89b-12d3-a456-426614174000']; },
    (p) => { p.records[0].mode = 'mixed'; },
    (p) => { p.records[0].resolution.status = 'unresolved'; },
    (p) => { p.records[0].retention = 'bad'; },
    (p) => { p.records[0].time = { status: 'normalized', role: 'occurred', basis_candidate_ids: [r.candidates[0].id], value: { type: 'date', date: '2026-02-30' } }; },
  ];
  for (const mutate of mutations) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r, context).ok, false); }
});

test('processing key is independently derived from trusted validation context', async () => {
  const { packet, reader: r, context } = await validFixture();
  const replaced = clone(packet);
  replaced.processing_key = `pk_${'b'.repeat(64)}`;
  const final = replaced.records[0];
  const proposalRecord = {
    kind: final.kind,
    statement: final.statement,
    retention: final.retention,
    retention_reason: final.retention_reason,
    source_candidate_ids: final.source_candidate_ids,
    time: final.time,
    resolution: Object.fromEntries(
      Object.entries(final.resolution).filter(([key]) => key !== 'status'),
    ),
  };
  replaced.records[0].record_id = `dr_${sha256(Buffer.from(
    `${replaced.processing_key}\n0\n${canonicalJson(proposalRecord)}`,
    'utf8',
  ))}`;
  assert.equal(validateFinalDtp(replaced, r, context).ok, false);

  for (const changedContext of [
    { ...context, processor_version: 'p2' },
    { ...context, instruction_version: 'i2' },
    { ...context, generation_profile: { ...context.generation_profile, provider: 'other' } },
    { ...context, generation_profile: { ...context.generation_profile, model: 'other' } },
    { ...context, generation_profile: { ...context.generation_profile, config_fingerprint: 'c'.repeat(64) } },
  ]) assert.equal(validateFinalDtp(packet, r, changedContext).ok, false);

  const runtimeOnly = clone(packet);
  runtimeOnly.generated_at = '2026-08-25T13:00:00+08:00';
  runtimeOnly.run_id = 'run_223e4567-e89b-12d3-a456-426614174000';
  runtimeOnly.generation.request_id = 'req_other';
  assert.equal(validateFinalDtp(runtimeOnly, r, context).ok, true);
});

test('zero input rejects records and non-null generation', async () => {
  for (const status of ['missing', 'empty']) {
    const r = reader([], status === 'missing' ? { source_status: status, source_sha256: null } : {});
    const result = await processDtp(r, CONFIG);
    const withRecord = clone(result.packet); withRecord.records = [{}];
    const context = validationContext();
    assert.equal(validateFinalDtp(result.packet, r, context).ok, true);
    assert.equal(validateFinalDtp(withRecord, r, context).ok, false);
    const withGeneration = clone(result.packet); withGeneration.generation.provider = 'fake';
    assert.equal(validateFinalDtp(withGeneration, r, context).ok, false);
  }
});
