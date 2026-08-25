'use strict';

const crypto = require('node:crypto');
const { deriveRecordMode, validateDtpProposal } = require('./dtp-proposal-validator');
const { expectedSource, validateFinalDtp, validateReaderResult } = require('./dtp-validator');
const { createProcessingKey, validateGenerationProfile } = require('./processing-key');
const { isProvider } = require('./providers/provider-contract');
const {
  canonicalJson, hasExactFields, isNonEmptyString, sha256,
} = require('./protocol-utils');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function generatedAtNow(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, -1)}+08:00`;
}

function validateConfig(config, needsProvider) {
  if (!config || !isNonEmptyString(config.processor_version)
      || !isNonEmptyString(config.instruction_version)) return false;
  if (!needsProvider) return true;
  return isProvider(config.provider)
    && validateGenerationProfile({
      provider: config.provider.provider,
      model: config.provider.model,
      config_fingerprint: config.provider.config_fingerprint,
    });
}

function providerRequest(reader, instructionVersion) {
  return {
    request_id: null,
    candidates: reader.candidates.map((candidate) => ({
      ...candidate,
      ...(candidate.relation === undefined ? {} : {
        relation: { ...candidate.relation },
      }),
    })),
    schema_version: 'dtp-proposal.v1',
    instructions: { version: instructionVersion },
    constraints: { logical_day: reader.logical_day },
  };
}

async function processDtp(reader, config) {
  if (!validateReaderResult(reader)) return failure('invalid_reader_result', 'reader result is invalid');
  const needsProvider = reader.candidate_count > 0;
  if (!validateConfig(config, needsProvider)) {
    return failure('invalid_processor_config', 'processor configuration is invalid');
  }
  const profile = needsProvider ? {
    provider: config.provider.provider,
    model: config.provider.model,
    config_fingerprint: config.provider.config_fingerprint,
  } : null;
  let processingKey;
  try {
    processingKey = createProcessingKey({
      logical_day: reader.logical_day,
      source_status: reader.source_status,
      source_sha256: reader.source_sha256,
      candidate_count: reader.candidate_count,
      processor_version: config.processor_version,
      instruction_version: config.instruction_version,
      generation_profile: profile,
    });
  } catch {
    return failure('invalid_processor_config', 'processing key inputs are invalid');
  }
  let proposal = { records: [] };
  let requestId = null;
  if (needsProvider) {
    let response;
    try {
      response = await config.provider.generateStructured(providerRequest(
        reader,
        config.instruction_version,
      ));
    } catch {
      return failure('provider_failed', 'provider generation failed');
    }
    if (!hasExactFields(response, ['proposal', 'request_id'])
        || !(response.request_id === null || isNonEmptyString(response.request_id))) {
      return failure('provider_failed', 'provider response wrapper is invalid');
    }
    proposal = response.proposal;
    requestId = response.request_id;
    const validation = validateDtpProposal(proposal, reader.candidates);
    if (!validation.ok) return failure('invalid_proposal', validation.reason);
  }
  const candidateMap = new Map(reader.candidates.map((candidate) => [candidate.id, candidate]));
  const records = proposal.records.map((record, index) => {
    const canonicalRecord = canonicalJson(record);
    const time = structuredClone(record.time);
    const proposalResolution = structuredClone(record.resolution);
    return {
      record_id: `dr_${sha256(Buffer.from(`${processingKey}\n${index}\n${canonicalRecord}`, 'utf8'))}`,
      kind: record.kind,
      statement: record.statement,
      retention: record.retention,
      retention_reason: record.retention_reason,
      source_candidate_ids: [...record.source_candidate_ids],
      mode: deriveRecordMode(record, candidateMap),
      time,
      resolution: {
        kind: proposalResolution.kind,
        status: proposalResolution.kind === 'conflict' ? 'unresolved' : 'resolved',
        ...Object.fromEntries(Object.entries(proposalResolution).filter(([key]) => key !== 'kind')),
      },
    };
  });
  const packet = {
    schema_version: 'dtp.v1',
    logical_day: reader.logical_day,
    generated_at: config.generated_at || generatedAtNow(),
    run_id: `run_${config.run_uuid || crypto.randomUUID()}`,
    processing_key: processingKey,
    processor_version: config.processor_version,
    instruction_version: config.instruction_version,
    input: {
      source_status: reader.source_status,
      candidate_count: reader.candidate_count,
      source_sha256: reader.source_sha256,
    },
    generation: needsProvider ? {
      provider: profile.provider,
      model: profile.model,
      request_id: requestId,
    } : { provider: null, model: null, request_id: null },
    sources: reader.candidates.map(expectedSource),
    records,
  };
  const finalValidation = validateFinalDtp(packet, reader, {
    processor_version: config.processor_version,
    instruction_version: config.instruction_version,
    generation_profile: profile,
  });
  return finalValidation.ok ? { ok: true, packet }
    : failure('invalid_final_dtp', finalValidation.reason);
}

module.exports = { generatedAtNow, processDtp, providerRequest };
