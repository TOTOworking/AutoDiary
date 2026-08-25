'use strict';

const { readDtpArtifact } = require('../dtp-artifact-reader');
const { routeDtpToWriteIntents } = require('../router/module-router');
const {
  hasExactFields, isNonEmptyString, isPlainObject,
} = require('../protocol-utils');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function isValidDryRunResult(result, intent) {
  return isPlainObject(result)
    && hasExactFields(result, [
      'ok', 'changed', 'document', 'module_id', 'before', 'after',
    ])
    && result.ok === true
    && typeof result.changed === 'boolean'
    && result.document === intent.document
    && result.module_id === intent.module_id
    && typeof result.before === 'string'
    && typeof result.after === 'string';
}

async function runDtpDryRun(config, dependencies = {}) {
  if (!hasExactFields(config, ['artifact_file', 'writer'])
      || !isNonEmptyString(config.artifact_file)
      || !config.writer || typeof config.writer.execute !== 'function') {
    return failure('invalid_dry_run_config', 'dry-run configuration is invalid');
  }
  const readArtifact = dependencies.read_artifact || readDtpArtifact;
  const route = dependencies.route || routeDtpToWriteIntents;
  const artifactResult = await readArtifact(config.artifact_file);
  if (!artifactResult.ok) return artifactResult;
  const routeResult = route(artifactResult.input);
  if (!routeResult.ok) return routeResult;

  const dryRunResults = [];
  for (const intent of routeResult.intents) {
    let result;
    try {
      result = await config.writer.execute(structuredClone(intent), { dry_run: true });
    } catch {
      return failure('writer_dry_run_failed', 'Writer dry run failed');
    }
    if (!isValidDryRunResult(result, intent)) {
      return failure('writer_dry_run_failed', 'Writer dry run failed');
    }
    dryRunResults.push(result);
  }
  return {
    ok: true,
    intents: routeResult.intents,
    dry_run_results: dryRunResults,
  };
}

module.exports = { runDtpDryRun };
