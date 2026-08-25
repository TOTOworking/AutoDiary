'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { processDtp } = require('../src/dtp-processor');
const { validateFinalDtp } = require('../src/dtp-validator');
const { FakeDtpProvider } = require('./helpers/fake-dtp-provider');
const { candidate, reader, record } = require('./dtp-test-helpers');

const CONFIG = { processor_version: 'p1', instruction_version: 'i1', generated_at: '2026-08-25T12:00:00+08:00', run_uuid: '123e4567-e89b-12d3-a456-426614174000' };
function clone(value) { return structuredClone(value); }
async function validFixture(candidates = [candidate()]) {
  const r = reader(candidates);
  const result = await processDtp(r, { ...CONFIG, provider: new FakeDtpProvider({ records: [record(candidates.map((c) => c.id))] }) });
  assert.equal(result.ok, true);
  return { packet: result.packet, reader: r };
}

test('program packet passes independent validation', async () => {
  const value = await validFixture();
  assert.deepEqual(validateFinalDtp(value.packet, value.reader), { ok: true });
});

test('top-level metadata is required, closed, and strictly formatted', async () => {
  const { packet, reader: r } = await validFixture();
  for (const mutate of [
    (p) => { delete p.processor_version; }, (p) => { p.extra = true; },
    (p) => { p.run_id = 'run_bad\n'; }, (p) => { p.processing_key = `pk_${'A'.repeat(64)}`; },
    (p) => { p.generated_at = '2026-08-25T12:00:00Z'; },
  ]) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r).ok, false); }
});

test('input and generation consistency are enforced', async () => {
  const { packet, reader: r } = await validFixture();
  for (const mutate of [
    (p) => { p.input.candidate_count = 2; }, (p) => { p.input.extra = true; },
    (p) => { p.input.source_sha256 = null; }, (p) => { p.generation.provider = null; },
    (p) => { p.generation.extra = true; },
  ]) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r).ok, false); }
});

test('source snapshot requires exact order, cardinality, and original values', async () => {
  const cs = [candidate(0, { mode: 'planned', when: 'later', context: 'ctx', relation: { type: 'clarifies', target_hint: 'x' } }), candidate(1, { mode: 'planned' })];
  const { packet, reader: r } = await validFixture(cs);
  const mutations = [
    (p) => { p.sources.pop(); }, (p) => { p.sources.push(clone(p.sources[0])); },
    (p) => { p.sources.reverse(); }, (p) => { p.sources[0].claim += 'x'; },
    (p) => { p.sources[0].evidence += 'x'; }, (p) => { p.sources[0].mode = null; },
    (p) => { p.sources[0].when = null; }, (p) => { p.sources[0].context = null; },
    (p) => { p.sources[0].relation.target_hint = 'y'; }, (p) => { p.sources[0].extra = true; },
  ];
  for (const mutate of mutations) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r).ok, false); }
});

test('record IDs, coverage, mode, resolution, retention, and time are revalidated', async () => {
  const { packet, reader: r } = await validFixture();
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
  for (const mutate of mutations) { const p = clone(packet); mutate(p); assert.equal(validateFinalDtp(p, r).ok, false); }
});

test('zero input rejects records and non-null generation', async () => {
  for (const status of ['missing', 'empty']) {
    const r = reader([], status === 'missing' ? { source_status: status, source_sha256: null } : {});
    const result = await processDtp(r, CONFIG);
    const withRecord = clone(result.packet); withRecord.records = [{}];
    assert.equal(validateFinalDtp(withRecord, r).ok, false);
    const withGeneration = clone(result.packet); withGeneration.generation.provider = 'fake';
    assert.equal(validateFinalDtp(withGeneration, r).ok, false);
  }
});
