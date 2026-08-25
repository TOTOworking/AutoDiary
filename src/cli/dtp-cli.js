'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readCandidates } = require('../candidate-reader');
const { getCandidateDirectory } = require('../config');
const { loadDeepSeekConfig } = require('../config-loader');
const { processDtp } = require('../dtp-processor');
const { createDeepSeekProvider } = require('../providers/deepseek-provider');

const PROCESSOR_VERSION = 'dtp-core.v1';
const INSTRUCTION_VERSION = 'deepseek-dtp.v1';

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function isWithinDirectory(directory, possibleChild) {
  const relative = path.relative(path.resolve(directory), path.resolve(possibleChild));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function parseDtpArgs(argv, cwd = process.cwd()) {
  if (!Array.isArray(argv) || argv[0] !== 'generate'
      || ![2, 4].includes(argv.length)
      || argv.length === 4 && argv[2] !== '--output') {
    return null;
  }
  const outputDirectory = argv.length === 4 ? argv[3] : path.resolve(cwd, 'dtp-output');
  if (typeof outputDirectory !== 'string' || outputDirectory.length === 0) return null;
  return { logical_day: argv[1], output_directory: outputDirectory };
}

async function runDtpCli(argv, dependencies = {}) {
  const parsed = parseDtpArgs(argv, dependencies.cwd);
  if (!parsed) {
    return failure(
      'invalid_command',
      'usage: node src/index.js dtp generate YYYY-MM-DD [--output DIRECTORY]',
    );
  }
  const env = dependencies.env || process.env;
  const loadConfig = dependencies.load_config || loadDeepSeekConfig;
  const read = dependencies.read_candidates || readCandidates;
  const createProvider = dependencies.create_provider || createDeepSeekProvider;
  const filesystem = dependencies.fs_impl || fs;
  const candidateDirectory = getCandidateDirectory(env);
  if (isWithinDirectory(candidateDirectory, parsed.output_directory)) {
    return failure('invalid_output_path', 'DTP output must be outside the Candidate directory');
  }
  let providerConfig;
  try {
    providerConfig = loadConfig(env);
  } catch (error) {
    if (error && error.code === 'missing_api_key') {
      return failure('missing_api_key', 'DeepSeek API key is missing');
    }
    return failure('invalid_config', 'DeepSeek configuration is invalid');
  }
  let readerResult;
  try {
    readerResult = await read(candidateDirectory, parsed.logical_day);
  } catch {
    return failure('candidate_read_failed', 'Candidate input could not be read');
  }
  if (!readerResult || readerResult.ok !== true) {
    return readerResult && readerResult.ok === false
      ? readerResult : failure('candidate_read_failed', 'Candidate input could not be read');
  }
  if (readerResult.source_status === 'missing') {
    return failure('candidate_not_found', 'Candidate input file does not exist');
  }
  let provider;
  try {
    provider = createProvider(providerConfig);
  } catch {
    return failure('provider_failed', 'provider initialization failed');
  }
  const result = await processDtp(readerResult, {
    processor_version: PROCESSOR_VERSION,
    instruction_version: INSTRUCTION_VERSION,
    provider,
  });
  if (!result.ok) return result;
  const artifactFile = path.join(parsed.output_directory, `${parsed.logical_day}.dtp.json`);
  try {
    await filesystem.mkdir(parsed.output_directory, { recursive: true });
    await filesystem.writeFile(artifactFile, `${JSON.stringify(result.packet, null, 2)}\n`, {
      encoding: 'utf8', flag: 'wx',
    });
  } catch {
    return failure('artifact_write_failed', 'DTP artifact could not be written');
  }
  return { ok: true, logical_day: parsed.logical_day, artifact_file: artifactFile };
}

module.exports = { parseDtpArgs, runDtpCli };
