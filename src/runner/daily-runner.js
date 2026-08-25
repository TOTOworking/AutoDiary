'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { adaptCyberbossExport } = require('../adapters/cyberboss-candidate-adapter');
const { runDtpCli } = require('../cli/dtp-cli');
const { readDtpArtifact } = require('../dtp-artifact-reader');
const { createObsidianWriter } = require('../obsidian-writer');
const { canonicalJson, isValidDate, sha256 } = require('../protocol-utils');
const { routeDtpToWriteIntents } = require('../router/module-router');
const { createRunLock, releaseRunLock } = require('../state/run-lock');
const { createRunStateStore } = require('../state/run-state-store');
const { createSourceLedger } = require('../state/source-ledger');

function failure(error_code, reason) { return { ok: false, error_code, reason }; }
function safeFailure(result, fallback) {
  return result && result.ok === false && typeof result.error_code === 'string'
    ? failure(result.error_code, typeof result.reason === 'string' ? result.reason : fallback)
    : failure(fallback, 'daily run failed');
}

async function runDaily(config, dependencies = {}) {
  if (!config || !isValidDate(config.logical_day)
      || !path.isAbsolute(config.source_file) || !path.isAbsolute(config.vault_directory)
      || !path.isAbsolute(config.state_root) || !path.isAbsolute(config.candidate_directory)
      || !path.isAbsolute(config.dtp_directory) || !path.isAbsolute(config.lock_path)) {
    return failure('invalid_daily_run_config', 'daily run configuration is invalid');
  }
  const filesystem = dependencies.fs_impl || fs;
  const acquire = dependencies.create_lock || createRunLock;
  const release = dependencies.release_lock || releaseRunLock;
  const lockResult = await acquire({ lock_path: config.lock_path, owner: 'autolog', logical_day: config.logical_day });
  if (!lockResult.ok) return safeFailure(lockResult, 'lock_create_failed');
  let state;
  let stateCreated = false;
  let finalResult;
  try {
    state = (dependencies.create_state_store || createRunStateStore)({ state_root: config.state_root });
    const runId = `run_${(dependencies.random_uuid || crypto.randomUUID)()}`;
    const created = await state.createRun({ run_id: runId, logical_day: config.logical_day });
    if (!created.ok) { finalResult = safeFailure(created, 'run_state_write_failed'); return finalResult; }
    stateCreated = true;
    let sourceText;
    try { sourceText = await filesystem.readFile(config.source_file, 'utf8'); }
    catch { finalResult = failure('source_read_failed', 'source export could not be read'); return finalResult; }
    const sourceHash = sha256(Buffer.from(sourceText, 'utf8'));
    const sourceLoaded = await state.advanceRun(config.logical_day, 'source_loaded', { source_snapshot_sha256: sourceHash });
    if (!sourceLoaded.ok) { finalResult = safeFailure(sourceLoaded, 'run_state_write_failed'); return finalResult; }

    const adapted = (dependencies.adapt_export || adaptCyberbossExport)(sourceText);
    if (!adapted.ok) { finalResult = safeFailure(adapted, 'adapter_failed'); return finalResult; }
    const records = sourceText.trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
    const ledger = (dependencies.create_ledger || createSourceLedger)({ ledger_path: path.join(config.state_root, 'source-ledger.jsonl') });
    const selected = [];
    const selectedSources = [];
    for (let index = 0; index < records.length; index += 1) {
      const source = { conversation_id: records[index].conversation_id, message_id: records[index].message_id, text: records[index].text, logical_day: config.logical_day };
      const lookup = await ledger.lookup(source);
      if (!lookup.ok) { finalResult = safeFailure(lookup, 'ledger_failed'); return finalResult; }
      if (lookup.state === 'processed' || lookup.state === 'needs_review') continue;
      if (lookup.state === 'new' || lookup.entry && lookup.entry.status === 'failed') {
        const discovered = await ledger.recordDiscovered(source);
        if (!discovered.ok) { finalResult = safeFailure(discovered, 'ledger_failed'); return finalResult; }
      }
      selected.push(adapted.candidates[index]);
      selectedSources.push(source);
    }
    const candidateFile = path.join(config.candidate_directory, `${config.logical_day}.jsonl`);
    try {
      await filesystem.mkdir(config.candidate_directory, { recursive: true });
      const candidateJsonl = selected.length ? `${selected.map(JSON.stringify).join('\n')}\n` : '';
      await filesystem.writeFile(candidateFile, candidateJsonl, { encoding: 'utf8', flag: 'wx' });
    } catch { finalResult = failure('candidate_write_failed', 'Candidate artifact could not be written'); return finalResult; }
    for (let index = 0; index < selectedSources.length; index += 1) {
      const written = await ledger.recordCandidateWritten(selectedSources[index], [selected[index].id]);
      if (!written.ok) { finalResult = safeFailure(written, 'ledger_failed'); return finalResult; }
    }
    const candidatesBuilt = await state.advanceRun(config.logical_day, 'candidates_built', { candidate_file: candidateFile, candidate_count: selected.length });
    if (!candidatesBuilt.ok) { finalResult = safeFailure(candidatesBuilt, 'run_state_write_failed'); return finalResult; }

    const runDtp = dependencies.run_dtp || runDtpCli;
    const dtpResult = await runDtp(['generate', config.logical_day, '--output', config.dtp_directory], {
      ...(dependencies.dtp_dependencies || {}),
      env: { ...(dependencies.env || process.env), AUTOLOG_CANDIDATE_DIR: config.candidate_directory },
    });
    if (!dtpResult.ok) { finalResult = safeFailure(dtpResult, 'dtp_failed'); return finalResult; }
    let packet;
    try { packet = JSON.parse(await filesystem.readFile(dtpResult.artifact_file, 'utf8')); }
    catch { finalResult = failure('invalid_artifact', 'DTP artifact could not be read'); return finalResult; }
    if (!packet || !/^pk_[0-9a-f]{64}$/.test(packet.processing_key)) { finalResult = failure('invalid_artifact', 'DTP artifact is invalid'); return finalResult; }
    const dtpGenerated = await state.advanceRun(config.logical_day, 'dtp_generated', { processing_key: packet.processing_key, dtp_artifact: dtpResult.artifact_file });
    if (!dtpGenerated.ok) { finalResult = safeFailure(dtpGenerated, 'run_state_write_failed'); return finalResult; }

    const artifactResult = await (dependencies.read_artifact || readDtpArtifact)(dtpResult.artifact_file);
    if (!artifactResult.ok) { finalResult = safeFailure(artifactResult, 'invalid_artifact'); return finalResult; }
    const routed = (dependencies.route || routeDtpToWriteIntents)(artifactResult.input);
    if (!routed.ok) { finalResult = safeFailure(routed, 'router_failed'); return finalResult; }
    const routedState = await state.advanceRun(config.logical_day, 'routed', {});
    if (!routedState.ok) { finalResult = safeFailure(routedState, 'run_state_write_failed'); return finalResult; }
    const writer = (dependencies.create_writer || createObsidianWriter)({ authorized_root: config.vault_directory });
    for (const intent of routed.intents) {
      const preview = await writer.execute(structuredClone(intent), { dry_run: true });
      if (!preview || preview.ok !== true) { finalResult = safeFailure(preview, 'writer_dry_run_failed'); return finalResult; }
    }
    const previewIdentity = `sha256:${sha256(canonicalJson({ processing_key: packet.processing_key, intents: routed.intents }))}`;
    const previewed = await state.advanceRun(config.logical_day, 'previewed', { preview_identity: previewIdentity });
    if (!previewed.ok) { finalResult = safeFailure(previewed, 'run_state_write_failed'); return finalResult; }
    finalResult = { ok: true, logical_day: config.logical_day, stage: 'previewed', candidate_count: selected.length, preview_identity: previewIdentity };
    return finalResult;
  } catch {
    finalResult = failure('daily_run_failed', 'daily run failed');
    return finalResult;
  } finally {
    if (stateCreated && finalResult && !finalResult.ok) await state.failRun(config.logical_day, finalResult.error_code).catch(() => {});
    const released = await release(lockResult.lock);
    if (finalResult && finalResult.ok && (!released || released.ok !== true)) Object.assign(finalResult, failure('lock_release_failed', 'run lock could not be released'));
  }
}

module.exports = { runDaily };
