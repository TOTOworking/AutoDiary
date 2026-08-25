'use strict';

const {
  hasExactFields, isNonEmptyString, isPlainObject, isValidDate,
} = require('../protocol-utils');

const RECORD_FIELDS = [
  'record_id', 'kind', 'statement', 'retention', 'retention_reason',
  'source_candidate_ids', 'mode', 'time', 'resolution',
];
const KINDS = new Set([
  'activity', 'measurement', 'state', 'resource_change', 'intention', 'task',
  'decision', 'routine', 'event', 'preference', 'evaluation', 'reflection',
]);
const RECORD_ID_PATTERN = /^dr_[0-9a-f]{64}$/;
const FORBIDDEN_MARKER = /<!--\s*\/?autolog:module\b/i;

function invalid(reason) {
  return { ok: false, error_code: 'invalid_router_input', reason };
}

function validateRouterInput(input) {
  if (!hasExactFields(input, ['schema_version', 'logical_day', 'records'])) {
    return invalid('router input must be a closed DTP record packet');
  }
  if (input.schema_version !== 'dtp.v1' || !isValidDate(input.logical_day)
      || !Array.isArray(input.records)) {
    return invalid('router input metadata is invalid');
  }
  for (const record of input.records) {
    if (!isPlainObject(record) || !hasExactFields(record, RECORD_FIELDS)) {
      return invalid('router record fields are invalid');
    }
    if (!RECORD_ID_PATTERN.test(record.record_id)
        || !KINDS.has(record.kind)
        || !isNonEmptyString(record.statement)
        || FORBIDDEN_MARKER.test(record.statement)) {
      return invalid('router record values are invalid');
    }
  }
  return { ok: true };
}

module.exports = {
  KINDS,
  RECORD_FIELDS,
  validateRouterInput,
};
