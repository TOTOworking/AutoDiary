'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {
  canonicalJson, hasExactFields, isCanonicalUuid, isNonEmptyString,
  isPlainObject, isSha256, isValidDate,
} = require('../protocol-utils');

const FIELDS = ['run_id', 'logical_day', 'stage', 'source_snapshot_sha256', 'candidate_file', 'candidate_count', 'processing_key', 'dtp_artifact', 'preview_identity', 'approval_status', 'apply_status', 'error_code'];
const NEXT = { created: 'source_loaded', source_loaded: 'candidates_built', candidates_built: 'dtp_generated', dtp_generated: 'routed', routed: 'previewed', previewed: 'approved', approved: 'applied' };
const PATCH_FIELDS = {
  source_loaded: ['source_snapshot_sha256'],
  candidates_built: ['candidate_file', 'candidate_count'],
  dtp_generated: ['processing_key', 'dtp_artifact'],
  routed: [], previewed: ['preview_identity'], approved: ['approval_status'], applied: ['apply_status'],
};
const STAGES = new Set([...Object.keys(NEXT), 'applied', 'failed']);

function failure(error_code, reason) { return { ok: false, error_code, reason }; }
function stateError(code, message) { return Object.freeze({ code, message }); }
function safeCode(value) { return typeof value === 'string' && /^[a-z][a-z0-9_]*$/.test(value); }
function nullableString(value) { return value === null || isNonEmptyString(value); }

function validManifest(value) {
  if (!hasExactFields(value, FIELDS)
      || typeof value.run_id !== 'string' || !value.run_id.startsWith('run_')
      || !isCanonicalUuid(value.run_id.slice(4)) || !isValidDate(value.logical_day)
      || !STAGES.has(value.stage)
      || !(value.source_snapshot_sha256 === null || isSha256(value.source_snapshot_sha256))
      || !nullableString(value.candidate_file)
      || !(value.candidate_count === null || Number.isSafeInteger(value.candidate_count) && value.candidate_count >= 0)
      || !(value.processing_key === null || /^pk_[0-9a-f]{64}$/.test(value.processing_key))
      || !nullableString(value.dtp_artifact)
      || !(value.preview_identity === null || /^sha256:[0-9a-f]{64}$/.test(value.preview_identity))
      || !['not_started', 'approved'].includes(value.approval_status)
      || !['not_started', 'applied'].includes(value.apply_status)
      || !(value.error_code === null || safeCode(value.error_code))) return false;
  const order = ['created', 'source_loaded', 'candidates_built', 'dtp_generated', 'routed', 'previewed', 'approved', 'applied'];
  const reached = value.stage === 'failed' ? -1 : order.indexOf(value.stage);
  if (reached >= 1 && value.source_snapshot_sha256 === null) return false;
  if (reached >= 2 && (value.candidate_file === null || value.candidate_count === null)) return false;
  if (reached >= 3 && (value.processing_key === null || value.dtp_artifact === null)) return false;
  if (reached >= 5 && value.preview_identity === null) return false;
  if (reached >= 6 && value.approval_status !== 'approved') return false;
  if (reached >= 7 && value.apply_status !== 'applied') return false;
  return value.stage === 'failed' ? value.error_code !== null : value.error_code === null;
}

function createRunStateStore(config, dependencies = {}) {
  if (!hasExactFields(config, ['state_root']) || !isNonEmptyString(config.state_root)
      || !path.isAbsolute(config.state_root)) throw stateError('invalid_run_state_config', 'run state configuration is invalid');
  const filesystem = dependencies.fs_impl || fs;
  const runsRoot = path.join(path.resolve(config.state_root), 'runs');
  const filename = (day) => path.join(runsRoot, `${day}.json`);

  async function loadRun(logicalDay) {
    if (!isValidDate(logicalDay)) return failure('invalid_run_manifest', 'logical day is invalid');
    let text;
    try { text = await filesystem.readFile(filename(logicalDay), 'utf8'); }
    catch (error) { return error && error.code === 'ENOENT' ? failure('run_not_found', 'run manifest does not exist') : failure('run_state_corrupt', 'run manifest could not be read'); }
    let manifest;
    try { manifest = JSON.parse(text); } catch { return failure('run_state_corrupt', 'run manifest is invalid'); }
    return validManifest(manifest) ? { ok: true, manifest } : failure('run_state_corrupt', 'run manifest is invalid');
  }

  async function persist(manifest, createOnly = false) {
    if (!validManifest(manifest)) return failure('invalid_run_manifest', 'run manifest is invalid');
    const target = filename(manifest.logical_day);
    const temporary = `${target}.${manifest.run_id}.tmp`;
    const encoded = `${JSON.stringify(manifest, null, 2)}\n`;
    try {
      await filesystem.mkdir(runsRoot, { recursive: true });
      if (createOnly) {
        try { await filesystem.lstat(target); return failure('run_already_exists', 'run already exists'); }
        catch (error) { if (!error || error.code !== 'ENOENT') return failure('run_state_write_failed', 'run state could not be inspected'); }
      }
      await filesystem.writeFile(temporary, encoded, { encoding: 'utf8', flag: 'wx' });
      const verified = JSON.parse(await filesystem.readFile(temporary, 'utf8'));
      if (canonicalJson(verified) !== canonicalJson(manifest)) {
        await filesystem.unlink(temporary).catch(() => {});
        return failure('run_state_write_failed', 'run state verification failed');
      }
      await filesystem.rename(temporary, target);
      const finalValue = JSON.parse(await filesystem.readFile(target, 'utf8'));
      if (canonicalJson(finalValue) !== canonicalJson(manifest)) return failure('run_state_write_failed', 'run state verification failed');
      return { ok: true, manifest: structuredClone(manifest) };
    } catch {
      await filesystem.unlink(temporary).catch(() => {});
      return failure('run_state_write_failed', 'run state write failed');
    }
  }

  async function createRun(input) {
    if (!hasExactFields(input, ['run_id', 'logical_day'])) return failure('invalid_run_manifest', 'run manifest is invalid');
    const manifest = { run_id: input.run_id, logical_day: input.logical_day, stage: 'created', source_snapshot_sha256: null, candidate_file: null, candidate_count: null, processing_key: null, dtp_artifact: null, preview_identity: null, approval_status: 'not_started', apply_status: 'not_started', error_code: null };
    return persist(manifest, true);
  }

  async function advanceRun(logicalDay, nextStage, patch) {
    const loaded = await loadRun(logicalDay);
    if (!loaded.ok) return loaded;
    if (loaded.manifest.stage === 'failed' || loaded.manifest.stage === 'applied'
        || NEXT[loaded.manifest.stage] !== nextStage) return failure('invalid_stage_transition', 'run stage transition is invalid');
    if (!isPlainObject(patch) || !hasExactFields(patch, PATCH_FIELDS[nextStage] || [])) return failure('invalid_run_patch', 'run patch is invalid');
    const next = { ...loaded.manifest, ...patch, stage: nextStage };
    return validManifest(next) ? persist(next) : failure('invalid_run_patch', 'run patch is invalid');
  }

  async function failRun(logicalDay, errorCode) {
    const loaded = await loadRun(logicalDay);
    if (!loaded.ok) return loaded;
    if (loaded.manifest.stage === 'failed' || loaded.manifest.stage === 'applied' || !safeCode(errorCode)) return failure('invalid_stage_transition', 'run stage transition is invalid');
    return persist({ ...loaded.manifest, stage: 'failed', error_code: errorCode });
  }

  async function isCompleted(logicalDay) {
    const loaded = await loadRun(logicalDay);
    return loaded.ok ? { ok: true, completed: loaded.manifest.stage === 'applied' } : loaded;
  }
  return Object.freeze({ createRun, loadRun, advanceRun, failRun, isCompleted });
}

module.exports = { createRunStateStore, validManifest };
