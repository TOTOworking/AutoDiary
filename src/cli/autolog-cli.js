'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { runDtpDryRun } = require('../e2e/dtp-dry-run');
const { runDtpApply } = require('../e2e/dtp-apply');
const { createObsidianWriter } = require('../obsidian-writer');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function parsePreviewArgs(argv) {
  if (!Array.isArray(argv) || argv.length !== 4
      || !['preview', 'apply'].includes(argv[0]) || argv[2] !== '--vault'
      || typeof argv[1] !== 'string' || argv[1].length === 0
      || typeof argv[3] !== 'string' || argv[3].length === 0) {
    return null;
  }
  return { command: argv[0], artifact_file: argv[1], vault_directory: argv[3] };
}

async function runAutologCli(argv, dependencies = {}) {
  const parsed = parsePreviewArgs(argv);
  if (!parsed) {
    return failure(
      'invalid_command',
      'usage: node src/index.js autolog preview|apply ARTIFACT_FILE --vault VAULT_DIR',
    );
  }
  const filesystem = dependencies.fs_impl || fs;
  const cwd = dependencies.cwd || process.cwd();
  const artifactFile = path.resolve(cwd, parsed.artifact_file);
  const vaultDirectory = path.resolve(cwd, parsed.vault_directory);
  if (path.extname(artifactFile).toLowerCase() !== '.json') {
    return failure('invalid_artifact', 'artifact must be an explicit JSON file');
  }
  try {
    const artifactStat = await filesystem.lstat(artifactFile);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) {
      return failure('invalid_artifact', 'artifact must be a regular JSON file');
    }
  } catch {
    return failure('invalid_artifact', 'artifact file does not exist');
  }
  try {
    const vaultStat = await filesystem.lstat(vaultDirectory);
    if (!vaultStat.isDirectory() || vaultStat.isSymbolicLink()) {
      return failure('invalid_vault', 'vault must be an existing directory');
    }
  } catch {
    return failure('invalid_vault', 'vault directory does not exist');
  }

  const createWriter = dependencies.create_writer || createObsidianWriter;
  const runApply = dependencies.run_apply || runDtpApply;
  const runDryRun = dependencies.run_dry_run || runDtpDryRun;
  let writer;
  try {
    writer = createWriter({ authorized_root: vaultDirectory });
  } catch {
    return failure('invalid_vault', 'vault is not authorized');
  }
  let result;
  try {
    result = parsed.command === 'apply'
      ? await runApply({ artifact_file: artifactFile, writer })
      : await runDryRun({ artifact_file: artifactFile, writer });
  } catch {
    return failure(`${parsed.command}_failed`, `${parsed.command} failed`);
  }
  if (!result || typeof result !== 'object') {
    return failure(`${parsed.command}_failed`, `${parsed.command} failed`);
  }
  if (result.ok !== true) {
    return failure(
      typeof result.error_code === 'string' ? result.error_code : `${parsed.command}_failed`,
      typeof result.reason === 'string' ? result.reason : `${parsed.command} failed`,
    );
  }
  if (parsed.command === 'apply') {
    if (!Array.isArray(result.applied)) return failure('apply_failed', 'apply failed');
    return { ok: true, applied: result.applied.map(({ module_id, document }) => ({
      module_id, document,
    })) };
  }
  if (!Array.isArray(result.intents)) return failure('preview_failed', 'preview failed');
  return {
    ok: true,
    dry_run: true,
    intents: result.intents.map((intent) => ({
      module_id: intent.module_id,
      document: intent.document,
    })),
  };
}

module.exports = { parsePreviewArgs, runAutologCli };
