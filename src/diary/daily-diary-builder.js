'use strict';

const { compareDateTimes } = require('../protocol-utils');
const {
  SCHEMA_VERSION,
  validateDiaryOutput,
  validateReaderResult,
} = require('./diary-contract');

function failure(reason) {
  return {
    ok: false,
    error_code: 'invalid_diary_input',
    reason,
  };
}

function formatTime(capturedAt) {
  return capturedAt.slice(11, 16);
}

function buildMarkdown(logicalDay, candidates) {
  const entries = candidates.map((candidate, index) => ({ candidate, index }));
  entries.sort((left, right) => (
    compareDateTimes(left.candidate.captured_at, right.candidate.captured_at)
      || left.index - right.index
  ));

  const body = entries.map(({ candidate }) => (
    `- ${formatTime(candidate.captured_at)} ${candidate.claim}`
  )).join('\n');

  return body.length === 0
    ? `# ${logicalDay}\n`
    : `# ${logicalDay}\n\n${body}\n`;
}

function buildDailyDiary(readerResult) {
  const inputError = validateReaderResult(readerResult);
  if (inputError) return failure(inputError);

  const output = {
    ok: true,
    schema_version: SCHEMA_VERSION,
    logical_day: readerResult.logical_day,
    candidate_count: readerResult.candidate_count,
    markdown: buildMarkdown(readerResult.logical_day, readerResult.candidates),
  };

  return validateDiaryOutput(output)
    ? output
    : failure('daily diary output is invalid');
}

module.exports = {
  buildDailyDiary,
};
