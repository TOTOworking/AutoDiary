'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {
  canonicalJson, hasExactFields, isCanonicalUuid, isNonEmptyString,
  isPlainObject, isSha256, isValidDate, sha256,
} = require('../protocol-utils');

const SOURCE_SYSTEM = 'cyberboss';
const ADAPTER_VERSION = 'cyberboss-candidate-adapter.v1';
const STATUSES = new Set(['discovered', 'candidate_written', 'no_candidate', 'needs_review', 'failed']);
const ENTRY_FIELDS = [
  'source_key', 'source_system', 'conversation_id', 'message_id', 'content_sha256',
  'logical_day', 'status', 'candidate_ids', 'adapter_version',
];
const TRANSITIONS = {
  discovered: new Set(['candidate_written', 'no_candidate', 'needs_review', 'failed']),
  failed: new Set(['discovered', 'candidate_written', 'no_candidate', 'needs_review', 'failed']),
  needs_review: new Set(['candidate_written', 'no_candidate', 'needs_review', 'failed']),
  candidate_written: new Set(),
  no_candidate: new Set(),
};

function failure(error_code, reason) { return { ok: false, error_code, reason }; }
function ledgerError(code, message) { return Object.freeze({ code, message }); }

function sourceKey(conversationId, messageId) {
  return `sha256:${sha256(canonicalJson({
    source_system: SOURCE_SYSTEM, conversation_id: conversationId, message_id: messageId,
  }))}`;
}

function describeSource(source) {
  if (!isPlainObject(source)
      || !hasExactFields(source, ['conversation_id', 'message_id', 'text', 'logical_day'])
      || !isNonEmptyString(source.conversation_id)
      || !isNonEmptyString(source.message_id)
      || typeof source.text !== 'string' || source.text.length === 0
      || !isValidDate(source.logical_day)) return null;
  return {
    source_key: sourceKey(source.conversation_id, source.message_id),
    source_system: SOURCE_SYSTEM,
    conversation_id: source.conversation_id,
    message_id: source.message_id,
    content_sha256: sha256(Buffer.from(source.text, 'utf8')),
    logical_day: source.logical_day,
    adapter_version: ADAPTER_VERSION,
  };
}

function validEntry(entry) {
  if (!hasExactFields(entry, ENTRY_FIELDS)
      || !/^sha256:[0-9a-f]{64}$/.test(entry.source_key)
      || entry.source_system !== SOURCE_SYSTEM
      || !isNonEmptyString(entry.conversation_id) || !isNonEmptyString(entry.message_id)
      || !isSha256(entry.content_sha256) || !isValidDate(entry.logical_day)
      || !STATUSES.has(entry.status) || entry.adapter_version !== ADAPTER_VERSION
      || !Array.isArray(entry.candidate_ids)
      || entry.candidate_ids.some((id) => typeof id !== 'string'
        || !id.startsWith('ce_') || !isCanonicalUuid(id.slice(3)))
      || new Set(entry.candidate_ids).size !== entry.candidate_ids.length
      || entry.source_key !== sourceKey(entry.conversation_id, entry.message_id)) return false;
  if (entry.status === 'candidate_written') return entry.candidate_ids.length > 0;
  return entry.candidate_ids.length === 0;
}

async function readEntries(filesystem, ledgerPath) {
  let bytes;
  try { bytes = await filesystem.readFile(ledgerPath); }
  catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, missing: true, entries: [] };
    return failure('ledger_corrupt', 'ledger could not be read');
  }
  if (bytes.length === 0) return { ok: true, entries: [] };
  const text = bytes.toString('utf8');
  if (!text.endsWith('\n')) return failure('ledger_corrupt', 'ledger has a partial final line');
  const entries = [];
  for (const line of text.slice(0, -1).split('\n')) {
    if (line.length === 0) return failure('ledger_corrupt', 'ledger contains a blank line');
    let entry;
    try { entry = JSON.parse(line); } catch { return failure('ledger_corrupt', 'ledger contains invalid JSON'); }
    if (!validEntry(entry)) return failure('ledger_corrupt', 'ledger contains an invalid entry');
    entries.push(entry);
  }
  return { ok: true, entries };
}

function latestBySource(entries) {
  const latest = new Map();
  for (const entry of entries) latest.set(entry.source_key, entry);
  return latest;
}

function createSourceLedger(config, dependencies = {}) {
  if (!hasExactFields(config, ['ledger_path']) || !isNonEmptyString(config.ledger_path)
      || !path.isAbsolute(config.ledger_path)) {
    throw ledgerError('invalid_ledger_config', 'ledger configuration is invalid');
  }
  const filesystem = dependencies.fs_impl || fs;
  const ledgerPath = path.resolve(config.ledger_path);

  async function lookup(source) {
    const descriptor = describeSource(source);
    if (!descriptor) return failure('invalid_source_identity', 'source identity is invalid');
    const loaded = await readEntries(filesystem, ledgerPath);
    if (!loaded.ok) return loaded;
    const previous = latestBySource(loaded.entries).get(descriptor.source_key);
    if (!previous) return { ok: true, state: 'new' };
    if (previous.content_sha256 !== descriptor.content_sha256) {
      return failure('source_changed', 'source content changed for an existing identity');
    }
    if (previous.status === 'candidate_written' || previous.status === 'no_candidate') {
      return { ok: true, state: 'processed', entry: structuredClone(previous) };
    }
    if (previous.status === 'needs_review') {
      return { ok: true, state: 'needs_review', entry: structuredClone(previous) };
    }
    return { ok: true, state: 'retryable', entry: structuredClone(previous) };
  }

  async function append(source, status, candidateIds) {
    const descriptor = describeSource(source);
    if (!descriptor) return failure('invalid_source_identity', 'source identity is invalid');
    if (!STATUSES.has(status) || !Array.isArray(candidateIds)) {
      return failure('invalid_ledger_entry', 'ledger entry is invalid');
    }
    const entry = { ...descriptor, status, candidate_ids: [...candidateIds] };
    if (!validEntry(entry)) return failure('invalid_ledger_entry', 'ledger entry is invalid');
    const loaded = await readEntries(filesystem, ledgerPath);
    if (!loaded.ok) return loaded;
    const previous = latestBySource(loaded.entries).get(entry.source_key);
    if (previous && previous.content_sha256 !== entry.content_sha256) {
      return failure('source_changed', 'source content changed for an existing identity');
    }
    if (previous && !TRANSITIONS[previous.status].has(status)) {
      return failure('invalid_state_transition', 'ledger state transition is invalid');
    }
    if (!previous && status !== 'discovered') {
      return failure('invalid_state_transition', 'ledger state transition is invalid');
    }
    const encoded = `${JSON.stringify(entry)}\n`;
    try {
      await filesystem.appendFile(ledgerPath, encoded, { encoding: 'utf8', flag: 'a' });
      const verified = await readEntries(filesystem, ledgerPath);
      if (!verified.ok || canonicalJson(verified.entries.at(-1)) !== canonicalJson(entry)) {
        return failure('ledger_write_failed', 'ledger append verification failed');
      }
    } catch { return failure('ledger_write_failed', 'ledger append failed'); }
    return { ok: true, entry: structuredClone(entry) };
  }

  return Object.freeze({
    lookup,
    recordDiscovered: (source) => append(source, 'discovered', []),
    recordCandidateWritten: (source, candidateIds) => append(source, 'candidate_written', candidateIds),
    recordNoCandidate: (source) => append(source, 'no_candidate', []),
    recordNeedsReview: (source) => append(source, 'needs_review', []),
    recordFailed: (source) => append(source, 'failed', []),
  });
}

module.exports = { ADAPTER_VERSION, createSourceLedger, describeSource, sourceKey };
