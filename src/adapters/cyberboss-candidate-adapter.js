'use strict';

const {
  isNonEmptyString, isPlainObject, isValidDate, isValidDateTime, sha256,
} = require('../protocol-utils');
const { validateCandidate } = require('../candidate-reader');

const ADAPTER_VERSION = 'cyberboss-candidate-adapter.v1';
const SOURCE_SYSTEM = 'cyberboss';
const EXPORT_SCHEMA_VERSION = 'cyberboss.autolog-export.v1';
const EXPORT_FIELDS = new Set([
  'export_schema_version', 'conversation_id', 'message_id', 'occurred_at',
  'speaker', 'text', 'context',
]);

function failure(error_code, reason, line) {
  const result = { ok: false, error_code, reason };
  if (line !== undefined) result.line = line;
  return result;
}

function candidateId(conversationId, messageId) {
  const digest = sha256([
    ADAPTER_VERSION, SOURCE_SYSTEM, conversationId, messageId,
  ].join('\n')).slice(0, 32);
  return `ce_${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20)}`;
}

function classifyMode(text) {
  if (/(如果|若是|假如|只要|unless|\bif\b)/i.test(text)) return 'conditional';
  if (/(可能|也许|大概|不确定|似乎|maybe|perhaps|probably|uncertain)/i.test(text)) return 'uncertain';
  if (/(计划|打算|准备|将要|之后要|plan(?:ned)?|intend|going to)/i.test(text)) return 'planned';
  return null;
}

function extractWhen(text) {
  const pattern = /\d{4}-\d{2}-\d{2}|\d{4}年\d{1,2}月\d{1,2}日|今天|昨天|明天|后天/g;
  for (const match of text.matchAll(pattern)) {
    const value = match[0];
    if (/^\d{4}-/.test(value) && !isValidDate(value)) continue;
    if (/^\d{4}年/.test(value)) {
      const parts = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(value);
      const normalized = `${parts[1]}-${parts[2].padStart(2, '0')}-${parts[3].padStart(2, '0')}`;
      if (!isValidDate(normalized)) continue;
    }
    return value;
  }
  return null;
}

function validateExportRecord(record) {
  if (!isPlainObject(record)
      || Object.keys(record).length !== EXPORT_FIELDS.size
      || Object.keys(record).some((field) => !EXPORT_FIELDS.has(field))) {
    return 'export record must be a closed object';
  }
  if (record.export_schema_version !== EXPORT_SCHEMA_VERSION) return 'unsupported export schema';
  if (!isNonEmptyString(record.conversation_id) || !isNonEmptyString(record.message_id)) {
    return 'source identifiers must be non-empty strings';
  }
  if (!isValidDateTime(record.occurred_at)) return 'occurred_at is invalid';
  if (record.speaker !== 'user') return 'only user messages are accepted';
  if (!isNonEmptyString(record.text)) return 'text must be a non-empty string';
  if (record.context !== null && !isNonEmptyString(record.context)) return 'context is invalid';
  return null;
}

function adaptCyberbossExport(jsonl) {
  if (typeof jsonl !== 'string' || jsonl.length === 0) {
    return failure('invalid_export', 'export must be non-empty JSONL');
  }
  const lines = jsonl.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const candidates = [];
  const seen = new Map();
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    if (lines[index].trim().length === 0) {
      return failure('invalid_export', 'blank lines are not allowed', lineNumber);
    }
    let record;
    try { record = JSON.parse(lines[index]); }
    catch { return failure('invalid_export', 'line is not valid JSON', lineNumber); }
    const recordError = validateExportRecord(record);
    if (recordError) {
      return failure(recordError === 'only user messages are accepted'
        ? 'unsupported_speaker' : 'invalid_export_record', recordError, lineNumber);
    }
    const sourceKey = `${record.conversation_id}\n${record.message_id}`;
    const textHash = sha256(record.text);
    if (seen.has(sourceKey)) {
      return failure(seen.get(sourceKey) === textHash
        ? 'duplicate_message_id' : 'source_changed',
      seen.get(sourceKey) === textHash
        ? 'message identity appears more than once' : 'message text changed for an existing identity',
      lineNumber);
    }
    seen.set(sourceKey, textHash);
    const candidate = {
      id: candidateId(record.conversation_id, record.message_id),
      captured_at: record.occurred_at,
      claim: record.text,
      evidence: record.text,
    };
    const mode = classifyMode(record.text);
    if (mode !== null) candidate.mode = mode;
    const when = extractWhen(record.text);
    if (when !== null) candidate.when = when;
    if (record.context !== null) candidate.context = record.context;
    const candidateError = validateCandidate(candidate);
    if (candidateError) return failure('invalid_candidate', 'candidate generation failed', lineNumber);
    candidates.push(candidate);
  }
  return {
    ok: true,
    adapter_version: ADAPTER_VERSION,
    candidate_count: candidates.length,
    candidates,
    candidate_jsonl: `${candidates.map(JSON.stringify).join('\n')}\n`,
  };
}

module.exports = {
  ADAPTER_VERSION,
  EXPORT_SCHEMA_VERSION,
  adaptCyberbossExport,
  candidateId,
  extractWhen,
};
