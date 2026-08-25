'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {
  isCanonicalUuid,
  isNonEmptyString,
  isPlainObject,
  isValidDate,
  isValidDateTime,
  sha256,
} = require('./protocol-utils');

const MODES = new Set(['planned', 'uncertain', 'conditional']);
const RELATION_TYPES = new Set(['supersedes', 'clarifies']);
const REQUIRED_FIELDS = ['id', 'captured_at', 'claim', 'evidence'];
const CANDIDATE_FIELDS = new Set([
  ...REQUIRED_FIELDS,
  'mode',
  'when',
  'context',
  'relation',
]);
const RELATION_FIELDS = new Set(['type', 'target_hint']);

function isValidCapturedAt(value) {
  return isValidDateTime(value);
}

function isValidLogicalDay(logicalDay) {
  return isValidDate(logicalDay);
}

function validateExactFields(value, allowedFields, label) {
  const extra = Object.keys(value).find((field) => !allowedFields.has(field));
  return extra ? `${label} has unsupported field: ${extra}` : null;
}

function validateCandidate(candidate) {
  if (!isPlainObject(candidate)) return 'candidate must be a JSON object';

  const fieldError = validateExactFields(candidate, CANDIDATE_FIELDS, 'candidate');
  if (fieldError) return fieldError;

  for (const field of REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(candidate, field)) {
      return `candidate is missing required field: ${field}`;
    }
    if (!isNonEmptyString(candidate[field])) {
      return `candidate field ${field} must be a non-empty string`;
    }
  }

  if (!candidate.id.startsWith('ce_') || !isCanonicalUuid(candidate.id.slice(3))) {
    return 'candidate field id must be ce_ followed by a canonical UUID';
  }
  if (!isValidCapturedAt(candidate.captured_at)) {
    return 'candidate field captured_at must be a valid ISO-8601 date-time with +08:00 offset';
  }

  for (const field of ['when', 'context']) {
    if (Object.prototype.hasOwnProperty.call(candidate, field)
        && !isNonEmptyString(candidate[field])) {
      return `candidate field ${field} must be a non-empty string`;
    }
  }

  if (Object.prototype.hasOwnProperty.call(candidate, 'mode')
      && !MODES.has(candidate.mode)) {
    return 'candidate field mode must be planned, uncertain, or conditional';
  }

  if (Object.prototype.hasOwnProperty.call(candidate, 'relation')) {
    if (!isPlainObject(candidate.relation)) {
      return 'candidate field relation must be an object';
    }
    const relationFieldError = validateExactFields(
      candidate.relation,
      RELATION_FIELDS,
      'relation',
    );
    if (relationFieldError) return relationFieldError;
    for (const field of RELATION_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(candidate.relation, field)) {
        return `relation is missing required field: ${field}`;
      }
      if (!isNonEmptyString(candidate.relation[field])) {
        return `relation field ${field} must be a non-empty string`;
      }
    }
    if (!RELATION_TYPES.has(candidate.relation.type)) {
      return 'relation field type must be supersedes or clarifies';
    }
  }

  return null;
}

function failure(logicalDay, sourceFile, line, reason) {
  const result = {
    ok: false,
    error_code: 'invalid_candidate_file',
    logical_day: logicalDay,
    source_file: sourceFile,
  };
  if (line !== undefined) result.line = line;
  if (reason) result.reason = reason;
  return result;
}

async function readCandidateFile(candidateFile, logicalDay) {
  if (!isValidLogicalDay(logicalDay)) {
    return {
      ok: false,
      error_code: 'invalid_logical_day',
      logical_day: logicalDay,
      reason: 'logical day must be a real calendar date in YYYY-MM-DD format',
    };
  }
  if (typeof candidateFile !== 'string' || candidateFile.length === 0) {
    return {
      ok: false,
      error_code: 'invalid_candidate_file',
      logical_day: logicalDay,
      reason: 'candidate file must be a non-empty path string',
    };
  }

  const sourceFile = candidateFile;
  let bytes;
  try {
    bytes = await fs.readFile(sourceFile);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        ok: true,
        logical_day: logicalDay,
        source_file: sourceFile,
        source_status: 'missing',
        source_sha256: null,
        candidate_count: 0,
        candidates: [],
      };
    }
    return failure(logicalDay, sourceFile, undefined, 'candidate file could not be read');
  }

  const sourceSha256 = sha256(bytes);
  if (bytes.length === 0) {
    return {
      ok: true,
      logical_day: logicalDay,
      source_file: sourceFile,
      source_status: 'empty',
      source_sha256: sourceSha256,
      candidate_count: 0,
      candidates: [],
    };
  }

  const content = bytes.toString('utf8');
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const candidates = [];

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (line.trim().length === 0) {
      return failure(logicalDay, sourceFile, lineNumber, 'blank physical lines are not allowed');
    }

    let candidate;
    try {
      candidate = JSON.parse(line);
    } catch {
      return failure(logicalDay, sourceFile, lineNumber, 'line is not valid JSON');
    }

    const validationError = validateCandidate(candidate);
    if (validationError) {
      return failure(logicalDay, sourceFile, lineNumber, validationError);
    }
    candidates.push(candidate);
  }

  return {
    ok: true,
    logical_day: logicalDay,
    source_file: sourceFile,
    source_status: 'present',
    source_sha256: sourceSha256,
    candidate_count: candidates.length,
    candidates,
  };
}

async function readCandidates(candidateDirectory, logicalDay) {
  if (!isValidLogicalDay(logicalDay)) {
    return {
      ok: false,
      error_code: 'invalid_logical_day',
      logical_day: logicalDay,
      reason: 'logical day must be a real calendar date in YYYY-MM-DD format',
    };
  }
  if (typeof candidateDirectory !== 'string' || candidateDirectory.length === 0) {
    return {
      ok: false,
      error_code: 'invalid_candidate_directory',
      logical_day: logicalDay,
      reason: 'candidate directory must be a non-empty path string',
    };
  }
  return readCandidateFile(path.join(candidateDirectory, `${logicalDay}.jsonl`), logicalDay);
}

module.exports = {
  isValidCapturedAt,
  isValidLogicalDay,
  readCandidateFile,
  readCandidates,
  validateCandidate,
};
