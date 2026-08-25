'use strict';

const {
  hasExactFields,
  isNonEmptyString,
  isSha256,
  isValidDate,
  sha256,
} = require('./protocol-utils');

const FINAL_SCHEMA_VERSION = 'dtp.v1';
const PROPOSAL_SCHEMA_VERSION = 'dtp-proposal.v1';

function validateGenerationProfile(profile) {
  return hasExactFields(profile, ['provider', 'model', 'config_fingerprint'])
    && isNonEmptyString(profile.provider)
    && isNonEmptyString(profile.model)
    && isSha256(profile.config_fingerprint);
}

function createProcessingKey(input) {
  if (!hasExactFields(input, [
    'logical_day',
    'source_status',
    'source_sha256',
    'candidate_count',
    'processor_version',
    'instruction_version',
    'generation_profile',
  ])) throw new TypeError('processing key input has invalid fields');
  if (!isValidDate(input.logical_day)
      || !['missing', 'empty', 'present'].includes(input.source_status)
      || !Number.isSafeInteger(input.candidate_count)
      || input.candidate_count < 0
      || !isNonEmptyString(input.processor_version)
      || !isNonEmptyString(input.instruction_version)) {
    throw new TypeError('processing key input is invalid');
  }
  if (input.source_status === 'missing') {
    if (input.source_sha256 !== null || input.candidate_count !== 0) {
      throw new TypeError('missing input must have null hash and zero candidates');
    }
  } else if (!isSha256(input.source_sha256)) {
    throw new TypeError('non-missing input must have a SHA-256 hash');
  }
  const zeroInput = input.candidate_count === 0;
  if ((zeroInput && input.generation_profile !== null)
      || (!zeroInput && !validateGenerationProfile(input.generation_profile))) {
    throw new TypeError('generation profile does not match input count');
  }

  const canonicalInput = {
    logical_day: input.logical_day,
    source_status: input.source_status,
    source_sha256: input.source_sha256,
    candidate_count: input.candidate_count,
    final_schema_version: FINAL_SCHEMA_VERSION,
    proposal_schema_version: PROPOSAL_SCHEMA_VERSION,
    processor_version: input.processor_version,
    instruction_version: input.instruction_version,
    generation_profile: input.generation_profile,
  };
  return `pk_${sha256(Buffer.from(JSON.stringify(canonicalInput), 'utf8'))}`;
}

module.exports = {
  FINAL_SCHEMA_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  createProcessingKey,
  validateGenerationProfile,
};
