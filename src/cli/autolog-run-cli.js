'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { isValidDate } = require('../protocol-utils');
const { runDaily } = require('../runner/daily-runner');

function failure(error_code, reason) { return { ok: false, error_code, reason }; }
function parseRunDailyArgs(argv) {
  if (!Array.isArray(argv) || argv.length !== 8 || argv[0] !== 'run-daily'
      || argv[1] !== '--day' || argv[3] !== '--candidates' || argv[5] !== '--vault'
      || argv[7] !== '--preview' || !isValidDate(argv[2])
      || typeof argv[4] !== 'string' || argv[4].length === 0
      || typeof argv[6] !== 'string' || argv[6].length === 0) return null;
  return { logical_day: argv[2], candidate_file: argv[4], vault_directory: argv[6] };
}

async function runAutologDailyCli(argv, dependencies = {}) {
  const parsed = parseRunDailyArgs(argv);
  if (!parsed) return failure('invalid_command', 'usage: node src/index.js autolog run-daily --day YYYY-MM-DD --candidates CANDIDATE_FILE --vault VAULT_DIR --preview');
  const cwd = path.resolve(dependencies.cwd || process.cwd());
  const filesystem = dependencies.fs_impl || fs;
  const candidateFile = path.resolve(cwd, parsed.candidate_file);
  const vaultDirectory = path.resolve(cwd, parsed.vault_directory);
  try {
    const candidateStat = await filesystem.lstat(candidateFile);
    if (!candidateStat.isFile() || candidateStat.isSymbolicLink()) return failure('invalid_candidates', 'candidates must be an explicit regular file');
  } catch { return failure('candidate_not_found', 'Candidate input file does not exist'); }
  try {
    const vaultStat = await filesystem.lstat(vaultDirectory);
    if (!vaultStat.isDirectory() || vaultStat.isSymbolicLink()) return failure('invalid_vault', 'vault must be an existing directory');
  } catch { return failure('invalid_vault', 'vault directory does not exist'); }
  const stateRoot = path.join(cwd, 'state', 'automation');
  return (dependencies.run_daily || runDaily)({
    logical_day: parsed.logical_day,
    candidate_file: candidateFile,
    vault_directory: vaultDirectory,
    state_root: stateRoot,
    dtp_directory: path.join(cwd, 'state', 'dtp'),
    lock_path: path.join(stateRoot, 'locks', 'autolog.lock'),
  }, dependencies);
}

module.exports = { parseRunDailyArgs, runAutologDailyCli };
