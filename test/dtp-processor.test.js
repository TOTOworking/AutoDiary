'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { processDtp } = require('../src/dtp-processor');
const { validateFinalDtp } = require('../src/dtp-validator');
const { FakeDtpProvider } = require('./helpers/fake-dtp-provider');
const { IDS, candidate, reader, record } = require('./dtp-test-helpers');

const FIXED = { processor_version: 'processor-v1', instruction_version: 'instruction-v1', generated_at: '2026-08-25T12:00:00+08:00', run_uuid: '123e4567-e89b-12d3-a456-426614174000' };

function validationContext(provider) {
  return {
    processor_version: FIXED.processor_version,
    instruction_version: FIXED.instruction_version,
    generation_profile: provider ? {
      provider: provider.provider,
      model: provider.model,
      config_fingerprint: provider.config_fingerprint,
    } : null,
  };
}

test('missing and empty inputs skip provider and produce valid zero packets', async () => {
  for (const source_status of ['missing', 'empty']) {
    const r = reader([], source_status === 'missing' ? { source_status, source_sha256: null } : {});
    const provider = new FakeDtpProvider({ records: [] });
    const result = await processDtp(r, { ...FIXED, provider });
    assert.equal(result.ok, true);
    assert.equal(provider.call_count, 0);
    assert.deepEqual(result.packet.generation, { provider: null, model: null, request_id: null });
    assert.deepEqual(result.packet.sources, []);
    assert.deepEqual(result.packet.records, []);
    assert.equal(validateFinalDtp(result.packet, r, validationContext()).ok, true);
  }
});

test('present input calls provider exactly once and preserves source and planned mode', async () => {
  const c = candidate(0, { mode: 'planned', claim: '  original  ', when: ' tomorrow ' });
  const r = reader([c]);
  const provider = new FakeDtpProvider({ records: [record()] });
  const result = await processDtp(r, { ...FIXED, provider });
  assert.equal(result.ok, true);
  assert.equal(provider.call_count, 1);
  assert.equal(result.packet.records[0].mode, 'planned');
  assert.equal(result.packet.sources[0].claim, '  original  ');
  assert.equal(result.packet.sources[0].when, ' tomorrow ');
  assert.equal(result.packet.sources[0].context, null);
  assert.equal(result.packet.sources[0].relation, null);
  assert.equal(validateFinalDtp(result.packet, r, validationContext(provider)).ok, true);
  assert.deepEqual(Object.keys(provider.requests[0]).sort(), [
    'candidates', 'constraints', 'instructions', 'request_id', 'schema_version',
  ]);
});

test('uncertain source cannot be mechanically upgraded', async () => {
  const r = reader([candidate(0, { mode: 'uncertain' })]);
  const result = await processDtp(r, { ...FIXED, provider: new FakeDtpProvider({ records: [record()] }) });
  assert.equal(result.packet.records[0].mode, 'uncertain');
});

test('provider boundary rejects metadata while proposal validation rejects invented IDs', async () => {
  const r = reader();
  for (const [proposal, errorCode] of [
    [{ records: [record(undefined, { mode: 'confirmed' })] }, 'provider_failed'],
    [{ records: [record(undefined, { sources: [] })] }, 'provider_failed'],
    [{ records: [record(undefined, { record_id: 'dr_fake' })] }, 'provider_failed'],
    [{ records: [record(['ce_423e4567-e89b-12d3-a456-426614174000'])] }, 'invalid_proposal'],
  ]) {
    const result = await processDtp(r, { ...FIXED, provider: new FakeDtpProvider(proposal) });
    assert.equal(result.ok, false);
    assert.equal(result.error_code, errorCode);
    assert.equal(result.packet, undefined);
  }
});

test('provider exceptions are caught without partial output', async () => {
  const result = await processDtp(reader(), { ...FIXED, provider: new FakeDtpProvider(null, { error: new Error('secret stack') }) });
  assert.deepEqual(result, { ok: false, error_code: 'provider_failed', reason: 'provider generation failed' });
});

test('provider request mutation cannot alter trusted Reader provenance', async () => {
  const relation = { type: 'clarifies', target_hint: 'original target' };
  const c = candidate(0, { relation });
  const r = reader([c]);
  const provider = new FakeDtpProvider({ records: [record()] });
  const generateStructured = provider.generateStructured.bind(provider);
  provider.generateStructured = async (request) => {
    request.candidates[0].relation.target_hint = 'provider mutation';
    return generateStructured(request);
  };

  const result = await processDtp(r, { ...FIXED, provider });

  assert.equal(result.ok, true);
  assert.equal(r.candidates[0].relation.target_hint, 'original target');
  assert.equal(result.packet.sources[0].relation.target_hint, 'original target');
  assert.equal(validateFinalDtp(result.packet, r, validationContext(provider)).ok, true);
});

test('final source snapshot does not share Reader relation references', async () => {
  const r = reader([candidate(0, {
    relation: { type: 'clarifies', target_hint: 'original target' },
  })]);
  const provider = new FakeDtpProvider({ records: [record()] });
  const result = await processDtp(r, { ...FIXED, provider });
  assert.equal(result.ok, true);
  r.candidates[0].relation.target_hint = 'reader mutation';
  assert.equal(result.packet.sources[0].relation.target_hint, 'original target');
});

test('provider must return a closed proposal wrapper', async () => {
  const r = reader();
  for (const response of [
    { records: [record()] },
    { proposal: { records: [record()] }, request_id: 'req_test', extra: true },
    { proposal: { records: [record()] } },
    { proposal: { records: [record()] }, request_id: ' ' },
  ]) {
    const provider = new FakeDtpProvider({ records: [record()] });
    provider.generateStructured = async () => response;
    const result = await processDtp(r, { ...FIXED, provider });
    assert.equal(result.error_code, 'provider_failed');
  }
});

test('final packet is isolated from all mutable proposal branches', async () => {
  const cases = [
    {
      candidates: [candidate(0, { when: 'today' }), candidate(1)],
      proposal: { records: [record([IDS[0], IDS[1]], {
        time: { status: 'normalized', role: 'occurred', basis_candidate_ids: [IDS[0]], value: { type: 'date', date: '2026-08-25' } },
        resolution: { kind: 'corrected', superseded_candidate_ids: [IDS[1]] },
      })] },
      mutate(proposal) {
        proposal.records[0].time.basis_candidate_ids[0] = IDS[1];
        proposal.records[0].time.value.date = '2026-08-24';
        proposal.records[0].resolution.superseded_candidate_ids[0] = IDS[0];
      },
    },
    {
      candidates: [candidate(0), candidate(1)],
      proposal: { records: [record([IDS[0], IDS[1]], {
        resolution: { kind: 'clarified', clarifying_candidate_ids: [IDS[1]] },
      })] },
      mutate(proposal) {
        proposal.records[0].resolution.clarifying_candidate_ids[0] = IDS[0];
      },
    },
    {
      candidates: [candidate(0), candidate(1)],
      proposal: { records: [record([IDS[0], IDS[1]], {
        retention: 'review',
        resolution: { kind: 'conflict', alternatives: [
          { statement: 'first', source_candidate_ids: [IDS[0]] },
          { statement: 'second', source_candidate_ids: [IDS[1]] },
        ] },
      })] },
      mutate(proposal) {
        proposal.records[0].resolution.alternatives[0].statement = 'mutated';
        proposal.records[0].resolution.alternatives[0].source_candidate_ids[0] = IDS[1];
      },
    },
  ];
  for (const item of cases) {
    const r = reader(item.candidates);
    const provider = new FakeDtpProvider(item.proposal);
    const result = await processDtp(r, { ...FIXED, provider });
    assert.equal(result.ok, true);
    const snapshot = structuredClone(result.packet);
    item.mutate(item.proposal);
    assert.deepEqual(result.packet, snapshot);
    assert.equal(validateFinalDtp(result.packet, r, validationContext(provider)).ok, true);
  }
});

test('invalid reader and config fail closed', async () => {
  assert.equal((await processDtp({ ok: false }, FIXED)).error_code, 'invalid_reader_result');
  assert.equal((await processDtp(reader(), FIXED)).error_code, 'invalid_processor_config');
});

test('processing key and record IDs exclude runtime metadata', async () => {
  const r = reader();
  const first = await processDtp(r, { ...FIXED, provider: new FakeDtpProvider({ records: [record()] }, { request_id: 'req_1' }) });
  const second = await processDtp(r, { ...FIXED, generated_at: '2026-08-25T13:00:00+08:00', run_uuid: '223e4567-e89b-12d3-a456-426614174000', provider: new FakeDtpProvider({ records: [record()] }, { request_id: 'req_2' }) });
  assert.equal(first.packet.processing_key, second.packet.processing_key);
  assert.equal(first.packet.records[0].record_id, second.packet.records[0].record_id);
  assert.notEqual(first.packet.run_id, second.packet.run_id);
});

test('artifact JSON round trip through system temp validates and always cleans up', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-dtp-roundtrip-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const r = reader();
  const provider = new FakeDtpProvider({ records: [record()] });
  const result = await processDtp(r, { ...FIXED, provider });
  const artifact = path.join(directory, 'packet.json');
  await fs.writeFile(artifact, JSON.stringify(result.packet), 'utf8');
  const parsed = JSON.parse(await fs.readFile(artifact, 'utf8'));
  assert.equal(validateFinalDtp(parsed, r, validationContext(provider)).ok, true);
});
