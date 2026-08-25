'use strict';

const { hasExactFields, isNonEmptyString, isPlainObject } = require('../../protocol-utils');

const KINDS = [
  'activity', 'measurement', 'state', 'resource_change', 'intention', 'task',
  'decision', 'routine', 'event', 'preference', 'evaluation', 'reflection',
];
const RETENTIONS = ['keep', 'drop', 'review'];
const ROLES = ['occurred', 'ongoing', 'planned', 'deadline', 'conditional', 'unspecified'];
const CANDIDATE_ID_PATTERN = '^ce_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

function closedObject(properties, required = Object.keys(properties)) {
  return { type: 'object', additionalProperties: false, properties, required };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

const idArray = {
  type: 'array', minItems: 1, uniqueItems: true,
  items: { type: 'string', pattern: CANDIDATE_ID_PATTERN },
};
const timeValue = {
  anyOf: [
    closedObject({ type: { enum: ['date'] }, date: { type: 'string' } }),
    closedObject({ type: { enum: ['datetime'] }, datetime: { type: 'string' } }),
    closedObject({
      type: { enum: ['date_range'] }, start: { type: 'string' }, end: { type: 'string' },
    }),
    closedObject({
      type: { enum: ['datetime_range'] }, start: { type: 'string' }, end: { type: 'string' },
    }),
  ],
};
const time = {
  anyOf: [
    closedObject({ status: { enum: ['none'] }, role: { enum: ['unspecified'] } }),
    closedObject({
      status: { enum: ['normalized'] }, role: { enum: ROLES },
      basis_candidate_ids: idArray, value: timeValue,
    }),
    closedObject({
      status: { enum: ['unresolved'] }, role: { enum: ROLES },
      basis_candidate_ids: idArray, reason: { type: 'string', minLength: 1 },
    }),
  ],
};
const alternative = closedObject({
  statement: { type: 'string', minLength: 1 }, source_candidate_ids: idArray,
});
const resolution = {
  anyOf: [
    closedObject({ kind: { enum: ['direct'] } }),
    closedObject({ kind: { enum: ['deduplicated'] } }),
    closedObject({
      kind: { enum: ['corrected'] }, superseded_candidate_ids: idArray,
    }),
    closedObject({
      kind: { enum: ['clarified'] }, clarifying_candidate_ids: idArray,
    }),
    closedObject({
      kind: { enum: ['conflict'] },
      alternatives: { type: 'array', minItems: 2, items: alternative },
    }),
  ],
};
const record = closedObject({
  kind: { type: 'string', enum: KINDS },
  statement: { type: 'string', minLength: 1 },
  retention: { type: 'string', enum: RETENTIONS },
  retention_reason: { type: 'string', minLength: 1 },
  source_candidate_ids: idArray,
  time,
  resolution,
});
const DEEPSEEK_PROPOSAL_SCHEMA = deepFreeze(closedObject({
  records: { type: 'array', items: record },
}));

function isStringArray(value) {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function validateTimeValue(value) {
  if (!isPlainObject(value)) return false;
  if (value.type === 'date') return hasExactFields(value, ['type', 'date'])
    && isNonEmptyString(value.date);
  if (value.type === 'datetime') return hasExactFields(value, ['type', 'datetime'])
    && isNonEmptyString(value.datetime);
  if (value.type === 'date_range' || value.type === 'datetime_range') {
    return hasExactFields(value, ['type', 'start', 'end'])
      && isNonEmptyString(value.start) && isNonEmptyString(value.end);
  }
  return false;
}

function validateTimeShape(value) {
  if (!isPlainObject(value) || !ROLES.includes(value.role)) return false;
  if (value.status === 'none') {
    return hasExactFields(value, ['status', 'role']) && value.role === 'unspecified';
  }
  if (value.status === 'normalized') {
    return hasExactFields(value, ['status', 'role', 'basis_candidate_ids', 'value'])
      && isStringArray(value.basis_candidate_ids) && validateTimeValue(value.value);
  }
  if (value.status === 'unresolved') {
    return hasExactFields(value, ['status', 'role', 'basis_candidate_ids', 'reason'])
      && isStringArray(value.basis_candidate_ids) && isNonEmptyString(value.reason);
  }
  return false;
}

function validateResolutionShape(value) {
  if (!isPlainObject(value)) return false;
  if (value.kind === 'direct' || value.kind === 'deduplicated') {
    return hasExactFields(value, ['kind']);
  }
  if (value.kind === 'corrected') {
    return hasExactFields(value, ['kind', 'superseded_candidate_ids'])
      && isStringArray(value.superseded_candidate_ids);
  }
  if (value.kind === 'clarified') {
    return hasExactFields(value, ['kind', 'clarifying_candidate_ids'])
      && isStringArray(value.clarifying_candidate_ids);
  }
  if (value.kind === 'conflict') {
    return hasExactFields(value, ['kind', 'alternatives'])
      && Array.isArray(value.alternatives)
      && value.alternatives.every((item) => hasExactFields(
        item, ['statement', 'source_candidate_ids'],
      ) && isNonEmptyString(item.statement) && isStringArray(item.source_candidate_ids));
  }
  return false;
}

function validateDeepSeekProposalShape(proposal) {
  if (!hasExactFields(proposal, ['records']) || !Array.isArray(proposal.records)) return false;
  return proposal.records.every((item) => hasExactFields(item, [
    'kind', 'statement', 'retention', 'retention_reason',
    'source_candidate_ids', 'time', 'resolution',
  ])
    && KINDS.includes(item.kind)
    && isNonEmptyString(item.statement)
    && RETENTIONS.includes(item.retention)
    && isNonEmptyString(item.retention_reason)
    && isStringArray(item.source_candidate_ids)
    && validateTimeShape(item.time)
    && validateResolutionShape(item.resolution));
}

module.exports = {
  CANDIDATE_ID_PATTERN,
  DEEPSEEK_PROPOSAL_SCHEMA,
  validateDeepSeekProposalShape,
};
