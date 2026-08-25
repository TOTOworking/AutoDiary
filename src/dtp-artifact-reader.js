'use strict';

const fs = require('node:fs/promises');
const {
  hasOnlyFields, isNonEmptyString, isPlainObject, isValidDate,
} = require('./protocol-utils');
const { validateRouterInput } = require('./router/router-contract');

const ALLOWED_ARTIFACT_FIELDS = [
  'schema_version', 'logical_day', 'generated_at', 'run_id', 'processing_key',
  'processor_version', 'instruction_version', 'input', 'generation', 'sources', 'records',
];

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

async function readDtpArtifact(artifactFile, dependencies = {}) {
  if (!isNonEmptyString(artifactFile)) {
    return failure('invalid_artifact', 'artifact file must be explicitly specified');
  }
  const filesystem = dependencies.fs_impl || fs;
  let text;
  try {
    text = await filesystem.readFile(artifactFile, 'utf8');
  } catch {
    return failure('invalid_artifact', 'artifact could not be read');
  }
  let artifact;
  try {
    artifact = JSON.parse(text);
  } catch {
    return failure('invalid_artifact', 'artifact is not valid JSON');
  }
  if (!isPlainObject(artifact) || !hasOnlyFields(artifact, ALLOWED_ARTIFACT_FIELDS)
      || artifact.schema_version !== 'dtp.v1'
      || !isValidDate(artifact.logical_day)
      || !Array.isArray(artifact.records)) {
    return failure('invalid_artifact', 'artifact envelope is invalid');
  }
  for (const record of artifact.records) {
    const validation = validateRouterInput({
      schema_version: artifact.schema_version,
      logical_day: artifact.logical_day,
      records: [record],
    });
    if (!validation.ok) {
      return failure('invalid_record', 'artifact contains an invalid DTP record');
    }
  }
  return {
    ok: true,
    input: {
      schema_version: artifact.schema_version,
      logical_day: artifact.logical_day,
      records: structuredClone(artifact.records),
    },
  };
}

module.exports = { readDtpArtifact };
