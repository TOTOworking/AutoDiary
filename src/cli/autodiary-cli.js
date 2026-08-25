'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readCandidateFile } = require('../candidate-reader');
const { buildDailyDiary } = require('../diary/daily-diary-builder');
const { createDailyDiaryWriter } = require('../diary/daily-diary-writer');
const { validateDiaryOutput } = require('../diary/diary-contract');
const { hasExactFields, isValidDate } = require('../protocol-utils');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function parseAutodiaryArgs(argv) {
  if (!Array.isArray(argv)
      || argv.length !== 7
      || !['preview', 'apply'].includes(argv[0])
      || argv[1] !== '--day'
      || argv[3] !== '--candidates'
      || argv[5] !== '--vault'
      || !isValidDate(argv[2])
      || typeof argv[4] !== 'string'
      || argv[4].length === 0
      || typeof argv[6] !== 'string'
      || argv[6].length === 0) {
    return null;
  }
  return {
    command: argv[0],
    logical_day: argv[2],
    candidate_file: argv[4],
    vault_directory: argv[6],
  };
}

async function regularFile(filesystem, filename) {
  try {
    const stat = await filesystem.lstat(filename);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function regularDirectory(filesystem, directory) {
  try {
    const stat = await filesystem.lstat(directory);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function runAutodiaryCli(argv, dependencies = {}) {
  const parsed = parseAutodiaryArgs(argv);
  if (!parsed) {
    return failure(
      'invalid_command',
      'usage: node src/index.js autodiary preview|apply --day YYYY-MM-DD --candidates FILE --vault VAULT_DIR',
    );
  }

  const cwd = path.resolve(dependencies.cwd || process.cwd());
  const filesystem = dependencies.fs_impl || fs;
  const candidateFile = path.resolve(cwd, parsed.candidate_file);
  const vaultDirectory = path.resolve(cwd, parsed.vault_directory);

  if (!await regularFile(filesystem, candidateFile)) {
    return failure('candidate_not_found', 'Candidate input must be an existing regular file');
  }
  if (!await regularDirectory(filesystem, vaultDirectory)) {
    return failure('invalid_vault', 'Vault must be an existing directory');
  }

  let readerResult;
  try {
    readerResult = await (dependencies.read_candidate_file || readCandidateFile)(
      candidateFile,
      parsed.logical_day,
    );
  } catch {
    return failure('candidate_read_failed', 'Candidate input could not be read');
  }
  if (!readerResult || readerResult.ok !== true) {
    return failure(
      readerResult && typeof readerResult.error_code === 'string'
        ? readerResult.error_code
        : 'candidate_read_failed',
      'Candidate input is invalid',
    );
  }

  let diary;
  try {
    diary = (dependencies.build_diary || buildDailyDiary)(readerResult);
  } catch {
    return failure('diary_build_failed', 'Daily diary could not be built');
  }
  if (!diary || diary.ok !== true) {
    return failure(
      diary && typeof diary.error_code === 'string'
        ? diary.error_code
        : 'diary_build_failed',
      'Daily diary could not be built',
    );
  }
  if (!validateDiaryOutput(diary)) {
    return failure('invalid_diary_output', 'Daily diary output is invalid');
  }

  const document = `Daily/${parsed.logical_day}.md`;
  let writer;
  try {
    writer = (dependencies.create_diary_writer || createDailyDiaryWriter)({
      authorized_root: vaultDirectory,
    });
  } catch {
    return failure('invalid_writer_config', 'Daily diary writer could not be configured');
  }

  let writeResult;
  try {
    writeResult = await writer.execute(
      { document, markdown: diary.markdown },
      { dry_run: parsed.command === 'preview' },
    );
  } catch {
    return failure('diary_write_failed', 'Daily diary write failed');
  }
  if (!writeResult || writeResult.ok !== true) {
    return failure(
      writeResult && typeof writeResult.error_code === 'string'
        ? writeResult.error_code
        : 'diary_write_failed',
      'Daily diary write failed',
    );
  }
  if (!hasExactFields(writeResult, ['ok', 'changed', 'document'])
      || typeof writeResult.changed !== 'boolean'
      || writeResult.document !== document) {
    return failure('invalid_writer_response', 'Daily diary writer response is invalid');
  }

  return {
    ok: true,
    command: parsed.command,
    dry_run: parsed.command === 'preview',
    logical_day: parsed.logical_day,
    candidate_count: diary.candidate_count,
    document,
    changed: writeResult.changed,
  };
}

module.exports = {
  parseAutodiaryArgs,
  runAutodiaryCli,
};
