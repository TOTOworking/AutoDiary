'use strict';

const { readDtpArtifact } = require('../dtp-artifact-reader');
const { routeDtpToWriteIntents } = require('../router/module-router');

function failure(error_code, reason) { return { ok: false, error_code, reason }; }

async function runDtpApply({ artifact_file, writer }) {
  const artifact = await readDtpArtifact(artifact_file);
  if (!artifact.ok) return artifact;
  const routed = routeDtpToWriteIntents(artifact.input);
  if (!routed.ok) return routed;
  for (const intent of routed.intents) {
    const checked = await writer.execute(structuredClone(intent), { dry_run: true });
    if (!checked || checked.ok !== true) return checked && checked.ok === false
      ? checked : failure('writer_apply_failed', 'Writer apply failed');
  }
  const applied = [];
  for (const intent of routed.intents) {
    let result;
    try { result = await writer.execute(structuredClone(intent), { dry_run: false }); }
    catch { return failure('writer_apply_failed', 'Writer apply failed'); }
    if (!result || result.ok !== true) return result && result.ok === false
      ? result : failure('writer_apply_failed', 'Writer apply failed');
    applied.push({ module_id: intent.module_id, document: intent.document });
  }
  return { ok: true, applied };
}

module.exports = { runDtpApply };
