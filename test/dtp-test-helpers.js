'use strict';

const crypto = require('node:crypto');

const IDS = [
  'ce_123e4567-e89b-12d3-a456-426614174000',
  'ce_223e4567-e89b-12d3-a456-426614174000',
  'ce_323e4567-e89b-12d3-a456-426614174000',
];

function candidate(index = 0, overrides = {}) {
  return {
    id: IDS[index], captured_at: '2026-08-25T10:00:00+08:00',
    claim: `claim ${index}`, evidence: `evidence ${index}`, ...overrides,
  };
}

function reader(candidates = [candidate()], overrides = {}) {
  return {
    ok: true, logical_day: '2026-08-25', source_file: 'X:\\fixture\\2026-08-25.jsonl',
    source_status: candidates.length ? 'present' : 'empty',
    source_sha256: crypto.createHash('sha256').update(candidates.length ? 'bytes' : '').digest('hex'),
    candidate_count: candidates.length, candidates, ...overrides,
  };
}

function record(ids = [IDS[0]], overrides = {}) {
  return {
    kind: 'activity', statement: 'did a thing', retention: 'keep',
    retention_reason: 'useful', source_candidate_ids: ids,
    time: { status: 'none', role: 'unspecified' },
    resolution: { kind: ids.length === 1 ? 'direct' : 'deduplicated' }, ...overrides,
  };
}

module.exports = { IDS, candidate, reader, record };
