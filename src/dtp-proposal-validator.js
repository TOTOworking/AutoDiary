'use strict';

const {
  compareDateTimes,
  hasExactFields,
  isCanonicalUuid,
  isNonEmptyString,
  isPlainObject,
  isValidDate,
  isValidDateTime,
} = require('./protocol-utils');

const KINDS = new Set([
  'activity', 'measurement', 'state', 'resource_change', 'intention', 'task',
  'decision', 'routine', 'event', 'preference', 'evaluation', 'reflection',
]);
const RETENTIONS = new Set(['keep', 'drop', 'review']);
const ROLES = new Set([
  'occurred', 'ongoing', 'planned', 'deadline', 'conditional', 'unspecified',
]);
const SOURCE_MODES = new Set(['confirmed', 'planned', 'uncertain', 'conditional']);

function candidateIdIsValid(value) {
  return typeof value === 'string'
    && value.startsWith('ce_')
    && isCanonicalUuid(value.slice(3));
}

function uniqueNonEmptyIds(ids) {
  return Array.isArray(ids)
    && ids.length > 0
    && ids.every(candidateIdIsValid)
    && new Set(ids).size === ids.length;
}

function normalizedCandidateMode(candidate) {
  return candidate.mode === undefined || candidate.mode === null
    ? 'confirmed'
    : candidate.mode;
}

function validateBasisIds(ids, recordSourceIds, candidateMap) {
  if (!uniqueNonEmptyIds(ids)) return 'time basis_candidate_ids must be non-empty and unique';
  for (const id of ids) {
    const candidate = candidateMap.get(id);
    if (!recordSourceIds.has(id)) return 'time basis candidate must belong to its record';
    if (!candidate || !Object.prototype.hasOwnProperty.call(candidate, 'when')) {
      return 'time basis candidate must have when';
    }
  }
  return null;
}

function validateNormalizedValue(value) {
  if (!isPlainObject(value) || !isNonEmptyString(value.type)) {
    return 'normalized time value must be an object with type';
  }
  if (value.type === 'date') {
    return hasExactFields(value, ['type', 'date']) && isValidDate(value.date)
      ? null : 'normalized date is invalid';
  }
  if (value.type === 'datetime') {
    return hasExactFields(value, ['type', 'datetime']) && isValidDateTime(value.datetime)
      ? null : 'normalized datetime is invalid';
  }
  if (value.type === 'date_range') {
    return hasExactFields(value, ['type', 'start', 'end'])
      && isValidDate(value.start)
      && isValidDate(value.end)
      && value.start < value.end
      ? null : 'normalized date range is invalid';
  }
  if (value.type === 'datetime_range') {
    return hasExactFields(value, ['type', 'start', 'end'])
      && isValidDateTime(value.start)
      && isValidDateTime(value.end)
      && compareDateTimes(value.start, value.end) < 0
      ? null : 'normalized datetime range is invalid';
  }
  return 'normalized time value type is invalid';
}

function validateTime(time, recordSourceIds, candidateMap) {
  if (!isPlainObject(time) || !ROLES.has(time.role)) return 'time is invalid';
  if (time.status === 'none') {
    return hasExactFields(time, ['status', 'role']) && time.role === 'unspecified'
      ? null : 'none time must contain only status and unspecified role';
  }
  if (time.status === 'normalized') {
    if (!hasExactFields(time, ['status', 'role', 'basis_candidate_ids', 'value'])) {
      return 'normalized time has invalid fields';
    }
    return validateBasisIds(time.basis_candidate_ids, recordSourceIds, candidateMap)
      || validateNormalizedValue(time.value);
  }
  if (time.status === 'unresolved') {
    if (!hasExactFields(time, ['status', 'role', 'basis_candidate_ids', 'reason'])
        || !isNonEmptyString(time.reason)) return 'unresolved time is invalid';
    return validateBasisIds(time.basis_candidate_ids, recordSourceIds, candidateMap);
  }
  return 'time status is invalid';
}

function validateAlternatives(alternatives, recordSourceIds) {
  if (!Array.isArray(alternatives) || alternatives.length < 2) {
    return 'conflict must have at least two alternatives';
  }
  const counts = new Map([...recordSourceIds].map((id) => [id, 0]));
  for (const alternative of alternatives) {
    if (!hasExactFields(alternative, ['statement', 'source_candidate_ids'])
        || !isNonEmptyString(alternative.statement)
        || !uniqueNonEmptyIds(alternative.source_candidate_ids)) {
      return 'conflict alternative is invalid';
    }
    for (const id of alternative.source_candidate_ids) {
      if (!counts.has(id)) return 'conflict alternative has unknown record source';
      counts.set(id, counts.get(id) + 1);
    }
  }
  return [...counts.values()].every((count) => count === 1)
    ? null : 'conflict alternatives must cover record sources exactly once';
}

function validateResolution(resolution, sourceIds, retention) {
  if (!isPlainObject(resolution) || !isNonEmptyString(resolution.kind)) {
    return 'resolution is invalid';
  }
  const sourceSet = new Set(sourceIds);
  if (resolution.kind === 'direct') {
    return hasExactFields(resolution, ['kind']) && sourceIds.length === 1
      ? null : 'direct resolution requires exactly one source';
  }
  if (resolution.kind === 'deduplicated') {
    return hasExactFields(resolution, ['kind']) && sourceIds.length >= 2
      ? null : 'deduplicated resolution requires at least two sources';
  }
  if (resolution.kind === 'corrected') {
    const ids = resolution.superseded_candidate_ids;
    if (!hasExactFields(resolution, ['kind', 'superseded_candidate_ids'])
        || sourceIds.length < 2 || !uniqueNonEmptyIds(ids)
        || ids.some((id) => !sourceSet.has(id))
        || ids.length >= sourceIds.length) return 'corrected resolution is invalid';
    return null;
  }
  if (resolution.kind === 'clarified') {
    const ids = resolution.clarifying_candidate_ids;
    if (!hasExactFields(resolution, ['kind', 'clarifying_candidate_ids'])
        || sourceIds.length < 2 || !uniqueNonEmptyIds(ids)
        || ids.some((id) => !sourceSet.has(id))
        || ids.length >= sourceIds.length) return 'clarified resolution is invalid';
    return null;
  }
  if (resolution.kind === 'conflict') {
    if (!hasExactFields(resolution, ['kind', 'alternatives'])
        || sourceIds.length < 2 || retention !== 'review') {
      return 'conflict resolution requires review and at least two sources';
    }
    return validateAlternatives(resolution.alternatives, sourceSet);
  }
  return 'resolution kind is invalid';
}

function deriveRecordMode(record, candidateMap) {
  const candidates = record.source_candidate_ids.map((id) => candidateMap.get(id));
  let effective = candidates;
  if (record.resolution.kind === 'corrected') {
    const superseded = new Set(record.resolution.superseded_candidate_ids);
    effective = candidates.filter((candidate) => !superseded.has(candidate.id));
  }
  const modes = new Set(effective.map(normalizedCandidateMode));
  if (record.resolution.kind === 'conflict') {
    return modes.size === 1 ? [...modes][0] : 'mixed';
  }
  if (modes.size !== 1) return null;
  return [...modes][0];
}

function validateDtpProposal(proposal, candidates) {
  if (!hasExactFields(proposal, ['records']) || !Array.isArray(proposal.records)) {
    return { ok: false, reason: 'proposal must contain only a records array' };
  }
  if (!Array.isArray(candidates)) return { ok: false, reason: 'candidates must be an array' };
  const candidateMap = new Map();
  for (const candidate of candidates) {
    if (!candidate || !candidateIdIsValid(candidate.id) || candidateMap.has(candidate.id)) {
      return { ok: false, reason: 'candidate IDs must be valid and unique' };
    }
    candidateMap.set(candidate.id, candidate);
  }
  const coverage = new Map([...candidateMap.keys()].map((id) => [id, 0]));
  for (let index = 0; index < proposal.records.length; index += 1) {
    const record = proposal.records[index];
    const prefix = `record ${index + 1}`;
    if (!hasExactFields(record, [
      'kind', 'statement', 'retention', 'retention_reason',
      'source_candidate_ids', 'time', 'resolution',
    ])) return { ok: false, reason: `${prefix} has invalid fields` };
    if (!KINDS.has(record.kind) || !isNonEmptyString(record.statement)
        || !RETENTIONS.has(record.retention)
        || !isNonEmptyString(record.retention_reason)
        || !uniqueNonEmptyIds(record.source_candidate_ids)) {
      return { ok: false, reason: `${prefix} has invalid values` };
    }
    for (const id of record.source_candidate_ids) {
      if (!coverage.has(id)) return { ok: false, reason: `${prefix} has unknown source ID` };
      coverage.set(id, coverage.get(id) + 1);
    }
    const sourceSet = new Set(record.source_candidate_ids);
    const timeError = validateTime(record.time, sourceSet, candidateMap);
    if (timeError) return { ok: false, reason: `${prefix}: ${timeError}` };
    if (record.time.status === 'unresolved' && record.retention !== 'review') {
      return { ok: false, reason: `${prefix}: unresolved time requires review` };
    }
    const resolutionError = validateResolution(
      record.resolution,
      record.source_candidate_ids,
      record.retention,
    );
    if (resolutionError) return { ok: false, reason: `${prefix}: ${resolutionError}` };
    const mode = deriveRecordMode(record, candidateMap);
    if (!mode || !SOURCE_MODES.has(mode) && mode !== 'mixed') {
      return { ok: false, reason: `${prefix} has incompatible source modes` };
    }
    if (mode === 'mixed' && record.retention !== 'review') {
      return { ok: false, reason: `${prefix} mixed mode requires review` };
    }
  }
  if ([...coverage.values()].some((count) => count !== 1)) {
    return { ok: false, reason: 'proposal must cover every Candidate exactly once' };
  }
  return { ok: true };
}

module.exports = {
  KINDS,
  RETENTIONS,
  ROLES,
  deriveRecordMode,
  normalizedCandidateMode,
  validateDtpProposal,
  validateTime,
};
