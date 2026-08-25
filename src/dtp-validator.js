'use strict';

const { validateCandidate } = require('./candidate-reader');
const {
  deriveRecordMode,
  validateDtpProposal,
} = require('./dtp-proposal-validator');
const { createProcessingKey, validateGenerationProfile } = require('./processing-key');
const {
  hasExactFields,
  isCanonicalUuid,
  isNonEmptyString,
  isSha256,
  isValidDate,
  isValidDateTime,
  canonicalJson,
  sha256,
} = require('./protocol-utils');

const SOURCE_FIELDS = [
  'candidate_id', 'captured_at', 'claim', 'evidence', 'mode', 'when', 'context', 'relation',
];
const RECORD_FIELDS = [
  'record_id', 'kind', 'statement', 'retention', 'retention_reason',
  'source_candidate_ids', 'mode', 'time', 'resolution',
];
const MODES = new Set(['confirmed', 'planned', 'uncertain', 'conditional', 'mixed']);

function expectedSource(candidate) {
  return {
    candidate_id: candidate.id,
    captured_at: candidate.captured_at,
    claim: candidate.claim,
    evidence: candidate.evidence,
    mode: candidate.mode ?? null,
    when: candidate.when ?? null,
    context: candidate.context ?? null,
    relation: candidate.relation === undefined ? null : { ...candidate.relation },
  };
}

function sameSource(source, expected) {
  if (source.candidate_id !== expected.candidate_id
      || source.captured_at !== expected.captured_at
      || source.claim !== expected.claim
      || source.evidence !== expected.evidence
      || source.mode !== expected.mode
      || source.when !== expected.when
      || source.context !== expected.context) return false;
  if (source.relation === null || expected.relation === null) {
    return source.relation === expected.relation;
  }
  return hasExactFields(source.relation, ['type', 'target_hint'])
    && hasExactFields(expected.relation, ['type', 'target_hint'])
    && source.relation.type === expected.relation.type
    && source.relation.target_hint === expected.relation.target_hint;
}

function finalResolutionToProposal(resolution) {
  if (!resolution || typeof resolution !== 'object') return null;
  const copy = { ...resolution };
  delete copy.status;
  return copy;
}

function validateReaderResult(reader) {
  if (!reader || reader.ok !== true || !isValidDate(reader.logical_day)
      || !['missing', 'empty', 'present'].includes(reader.source_status)
      || !Number.isSafeInteger(reader.candidate_count) || reader.candidate_count < 0
      || !Array.isArray(reader.candidates) || reader.candidate_count !== reader.candidates.length) {
    return false;
  }
  if (reader.source_status === 'missing') {
    if (reader.source_sha256 !== null || reader.candidate_count !== 0) return false;
  } else if (!isSha256(reader.source_sha256)) return false;
  if (reader.source_status === 'empty' && reader.candidate_count !== 0) return false;
  const ids = new Set();
  return reader.candidates.every((candidate) => {
    const valid = validateCandidate(candidate) === null && !ids.has(candidate.id);
    ids.add(candidate.id);
    return valid;
  });
}

function fail(reason) {
  return { ok: false, reason };
}

function validateFinalDtp(packet, reader, context) {
  try {
    if (!validateReaderResult(reader)) return fail('reader result is invalid');
    const zero = reader.candidate_count === 0;
    if (!hasExactFields(context, [
      'processor_version', 'instruction_version', 'generation_profile',
    ]) || !isNonEmptyString(context.processor_version)
        || !isNonEmptyString(context.instruction_version)
        || (zero && context.generation_profile !== null)
        || (!zero && !validateGenerationProfile(context.generation_profile))) {
      return fail('final validation context is invalid');
    }
    if (!hasExactFields(packet, [
      'schema_version', 'logical_day', 'generated_at', 'run_id', 'processing_key',
      'processor_version', 'instruction_version', 'input', 'generation', 'sources', 'records',
    ])) return fail('final DTP top-level fields are invalid');
    if (packet.schema_version !== 'dtp.v1' || packet.logical_day !== reader.logical_day
        || !isValidDateTime(packet.generated_at)
        || typeof packet.run_id !== 'string' || !packet.run_id.startsWith('run_')
        || !isCanonicalUuid(packet.run_id.slice(4))
        || typeof packet.processing_key !== 'string' || !packet.processing_key.startsWith('pk_')
        || !isSha256(packet.processing_key.slice(3))
        || packet.processor_version !== context.processor_version
        || packet.instruction_version !== context.instruction_version) {
      return fail('final DTP metadata is invalid');
    }
    if (!hasExactFields(packet.input, ['source_status', 'candidate_count', 'source_sha256'])
        || packet.input.source_status !== reader.source_status
        || packet.input.candidate_count !== reader.candidate_count
        || packet.input.source_sha256 !== reader.source_sha256) return fail('input metadata is inconsistent');
    if (!hasExactFields(packet.generation, ['provider', 'model', 'request_id'])) {
      return fail('generation metadata fields are invalid');
    }
    if (zero) {
      if (packet.generation.provider !== null || packet.generation.model !== null
          || packet.generation.request_id !== null) return fail('zero-input generation must be null');
    } else if (!isNonEmptyString(packet.generation.provider)
        || !isNonEmptyString(packet.generation.model)
        || packet.generation.provider !== context.generation_profile.provider
        || packet.generation.model !== context.generation_profile.model
        || !(packet.generation.request_id === null || isNonEmptyString(packet.generation.request_id))) {
      return fail('present generation metadata is invalid');
    }
    const expectedProcessingKey = createProcessingKey({
      logical_day: reader.logical_day,
      source_status: reader.source_status,
      source_sha256: reader.source_sha256,
      candidate_count: reader.candidate_count,
      processor_version: context.processor_version,
      instruction_version: context.instruction_version,
      generation_profile: context.generation_profile,
    });
    if (packet.processing_key !== expectedProcessingKey) {
      return fail('processing key is not deterministic');
    }
    if (!Array.isArray(packet.sources) || packet.sources.length !== reader.candidates.length) {
      return fail('sources do not match reader candidates');
    }
    for (let index = 0; index < packet.sources.length; index += 1) {
      if (!hasExactFields(packet.sources[index], SOURCE_FIELDS)
          || !sameSource(packet.sources[index], expectedSource(reader.candidates[index]))) {
        return fail('source snapshot does not exactly match reader order and values');
      }
    }
    if (!Array.isArray(packet.records)) return fail('records must be an array');
    if (zero && packet.records.length !== 0) return fail('zero input cannot contain records');
    const recordIds = new Set();
    const proposal = { records: [] };
    for (const record of packet.records) {
      if (!hasExactFields(record, RECORD_FIELDS)
          || typeof record.record_id !== 'string' || !record.record_id.startsWith('dr_')
          || !isSha256(record.record_id.slice(3)) || recordIds.has(record.record_id)
          || !MODES.has(record.mode)) return fail('final record fields are invalid');
      recordIds.add(record.record_id);
      const resolution = finalResolutionToProposal(record.resolution);
      if (!resolution) return fail('final resolution is invalid');
      const expectedStatus = resolution.kind === 'conflict' ? 'unresolved' : 'resolved';
      if (!hasExactFields(record.resolution, [
        ...Object.keys(resolution), 'status',
      ]) || record.resolution.status !== expectedStatus) return fail('final resolution status is invalid');
      proposal.records.push({
        kind: record.kind,
        statement: record.statement,
        retention: record.retention,
        retention_reason: record.retention_reason,
        source_candidate_ids: record.source_candidate_ids,
        time: record.time,
        resolution,
      });
    }
    const proposalResult = validateDtpProposal(proposal, reader.candidates);
    if (!proposalResult.ok) return fail(`final records are invalid: ${proposalResult.reason}`);
    const candidateMap = new Map(reader.candidates.map((candidate) => [candidate.id, candidate]));
    for (let index = 0; index < packet.records.length; index += 1) {
      if (packet.records[index].mode !== deriveRecordMode(proposal.records[index], candidateMap)) {
        return fail('final record mode is not deterministic');
      }
      const expectedId = `dr_${sha256(Buffer.from(
        `${packet.processing_key}\n${index}\n${canonicalJson(proposal.records[index])}`,
        'utf8',
      ))}`;
      if (packet.records[index].record_id !== expectedId) {
        return fail('final record ID is not deterministic');
      }
    }
    return { ok: true };
  } catch {
    return fail('final DTP validation failed');
  }
}

module.exports = { expectedSource, validateFinalDtp, validateReaderResult };
