'use strict';

const {
  hasExactFields,
  isNonEmptyString,
  isSha256,
  isValidDate,
} = require('../protocol-utils');
const { validateCandidate } = require('../candidate-reader');

const READER_FIELDS = [
  'ok',
  'logical_day',
  'source_file',
  'source_status',
  'source_sha256',
  'candidate_count',
  'candidates',
];
const OUTPUT_FIELDS = [
  'ok',
  'schema_version',
  'logical_day',
  'candidate_count',
  'markdown',
];
const SOURCE_STATUSES = new Set(['missing', 'empty', 'present']);
const SCHEMA_VERSION = 'autodiary.daily-markdown.v1';

function validateReaderResult(value) {
  if (!hasExactFields(value, READER_FIELDS)
      || value.ok !== true
      || !isValidDate(value.logical_day)
      || !isNonEmptyString(value.source_file)
      || !SOURCE_STATUSES.has(value.source_status)
      || !Number.isSafeInteger(value.candidate_count)
      || value.candidate_count < 0
      || !Array.isArray(value.candidates)
      || value.candidate_count !== value.candidates.length) {
    return 'input must be a successful Candidate Reader result';
  }

  if (value.source_status === 'missing') {
    if (value.source_sha256 !== null || value.candidate_count !== 0) {
      return 'missing Candidate source must have no hash or candidates';
    }
  } else if (!isSha256(value.source_sha256)) {
    return 'Candidate source hash is invalid';
  }

  if (value.source_status === 'empty' && value.candidate_count !== 0) {
    return 'empty Candidate source must have no candidates';
  }
  if (value.source_status === 'present' && value.candidate_count === 0) {
    return 'present Candidate source must contain candidates';
  }

  for (const candidate of value.candidates) {
    const error = validateCandidate(candidate);
    if (error) return `invalid Candidate: ${error}`;
  }
  return null;
}

function validateDiaryOutput(value) {
  return hasExactFields(value, OUTPUT_FIELDS)
    && value.ok === true
    && value.schema_version === SCHEMA_VERSION
    && isValidDate(value.logical_day)
    && Number.isSafeInteger(value.candidate_count)
    && value.candidate_count >= 0
    && typeof value.markdown === 'string';
}

module.exports = {
  SCHEMA_VERSION,
  validateDiaryOutput,
  validateReaderResult,
};
