'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { deriveRecordMode, validateDtpProposal } = require('../src/dtp-proposal-validator');
const { IDS, candidate, record } = require('./dtp-test-helpers');

function check(records, candidates) { return validateDtpProposal({ records }, candidates); }

test('accepts all resolution shapes', () => {
  const cs = [candidate(0), candidate(1), candidate(2)];
  const cases = [
    record(),
    record([IDS[0], IDS[1]]),
    record([IDS[0], IDS[1]], { resolution: { kind: 'corrected', superseded_candidate_ids: [IDS[0]] } }),
    record([IDS[0], IDS[1]], { resolution: { kind: 'clarified', clarifying_candidate_ids: [IDS[1]] } }),
    record([IDS[0], IDS[1]], { retention: 'review', resolution: { kind: 'conflict', alternatives: [
      { statement: 'a', source_candidate_ids: [IDS[0]] }, { statement: 'b', source_candidate_ids: [IDS[1]] },
    ] } }),
  ];
  for (const item of cases) {
    const used = new Set(item.source_candidate_ids);
    assert.equal(check([item], cs.filter((c) => used.has(c.id))).ok, true);
  }
});

test('closed proposal schemas reject metadata, mode, provenance, and nested extras', () => {
  for (const mutation of [
    { top: true },
    { records: [record(undefined, { mode: 'confirmed' })] },
    { records: [record(undefined, { record_id: 'dr_x' })] },
    { records: [record(undefined, { sources: [] })] },
    { records: [record(undefined, { time: { status: 'none', role: 'unspecified', raw_when: 'today' } })] },
    { records: [record(undefined, { resolution: { kind: 'direct', extra: true } })] },
  ]) {
    const proposal = mutation.records ? mutation : { records: [record()], ...mutation };
    assert.equal(validateDtpProposal(proposal, [candidate()]).ok, false);
  }
});

test('coverage rejects unknown, missing, duplicate within and across records', () => {
  assert.equal(check([record(['ce_423e4567-e89b-12d3-a456-426614174000'])], [candidate()]).ok, false);
  assert.equal(check([], [candidate()]).ok, false);
  assert.equal(check([record([IDS[0], IDS[0]])], [candidate()]).ok, false);
  assert.equal(check([record(), record()], [candidate()]).ok, false);
});

test('resolution cardinality and conflict coverage are enforced', () => {
  const cs = [candidate(0), candidate(1)];
  const invalid = [
    record([IDS[0], IDS[1]], { resolution: { kind: 'direct' } }),
    record([IDS[0]], { resolution: { kind: 'deduplicated' } }),
    record([IDS[0], IDS[1]], { resolution: { kind: 'corrected', superseded_candidate_ids: [IDS[0], IDS[1]] } }),
    record([IDS[0], IDS[1]], { resolution: { kind: 'clarified', clarifying_candidate_ids: [IDS[2]] } }),
    record([IDS[0], IDS[1]], { resolution: { kind: 'conflict', alternatives: [{ statement: 'a', source_candidate_ids: [IDS[0]] }] } }),
    record([IDS[0], IDS[1]], { retention: 'review', resolution: { kind: 'conflict', alternatives: [
      { statement: 'a', source_candidate_ids: [IDS[0]] }, { statement: 'b', source_candidate_ids: [IDS[0]] },
    ] } }),
  ];
  for (const item of invalid) assert.equal(check([item], cs).ok, false);
});

test('mode derivation preserves hard provenance rules', () => {
  for (const mode of [undefined, 'planned', 'uncertain', 'conditional']) {
    const c = candidate(0, mode ? { mode } : {});
    const r = record();
    assert.equal(deriveRecordMode(r, new Map([[c.id, c]])), mode || 'confirmed');
  }
  const mixed = [candidate(0), candidate(1, { mode: 'planned' })];
  assert.equal(check([record([IDS[0], IDS[1]])], mixed).ok, false);
  const corrected = record([IDS[0], IDS[1]], { resolution: { kind: 'corrected', superseded_candidate_ids: [IDS[1]] } });
  assert.equal(check([corrected], mixed).ok, true);
  const conflict = record([IDS[0], IDS[1]], { retention: 'review', resolution: { kind: 'conflict', alternatives: [
    { statement: 'a', source_candidate_ids: [IDS[0]] }, { statement: 'b', source_candidate_ids: [IDS[1]] },
  ] } });
  assert.equal(check([conflict], mixed).ok, true);
  assert.equal(deriveRecordMode(conflict, new Map(mixed.map((c) => [c.id, c]))), 'mixed');
  assert.equal(check([{ ...conflict, retention: 'keep' }], mixed).ok, false);
});

test('time variants validate strict dates, offsets, bases, and review for unresolved', () => {
  const c = candidate(0, { when: 'today' });
  const valid = [
    { status: 'none', role: 'unspecified' },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'date', date: '2026-08-25' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'datetime', datetime: '2026-08-25T12:00:00+08:00' } },
    { status: 'normalized', role: 'ongoing', basis_candidate_ids: [c.id], value: { type: 'date_range', start: '2026-08-24', end: '2026-08-25' } },
    { status: 'normalized', role: 'ongoing', basis_candidate_ids: [c.id], value: { type: 'datetime_range', start: '2026-08-25T10:00:00+08:00', end: '2026-08-25T11:00:00+08:00' } },
    { status: 'unresolved', role: 'unspecified', basis_candidate_ids: [c.id], reason: 'ambiguous' },
  ];
  for (const time of valid) assert.equal(check([record(undefined, { time, retention: time.status === 'unresolved' ? 'review' : 'keep' })], [c]).ok, true);
  const invalid = [
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'date', date: '2026-02-30' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'datetime', datetime: '2026-08-25T25:00:00+08:00' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'datetime', datetime: '2026-08-25T12:00:00Z' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id], value: { type: 'datetime', datetime: '2026-08-25T12:00:00+09:00' } },
    { status: 'normalized', role: 'ongoing', basis_candidate_ids: [c.id], value: { type: 'date_range', start: '2026-08-25', end: '2026-08-25' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [IDS[1]], value: { type: 'date', date: '2026-08-25' } },
    { status: 'normalized', role: 'occurred', basis_candidate_ids: [c.id, c.id], value: { type: 'date', date: '2026-08-25' } },
    { status: 'unresolved', role: 'unspecified', basis_candidate_ids: [c.id], reason: ' ' },
  ];
  for (const time of invalid) assert.equal(check([record(undefined, { time, retention: 'review' })], [c]).ok, false);
  assert.equal(check([record(undefined, { time: valid[1] })], [candidate()]).ok, false);
});

test('semantic classification such as one-off activity versus routine remains provider quality responsibility', () => {
  const proposal = record(undefined, { kind: 'routine' });
  assert.equal(check([proposal], [candidate(0, { claim: 'I ran once' })]).ok, true);
});
