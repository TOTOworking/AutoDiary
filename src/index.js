#!/usr/bin/env node
'use strict';

const { getCandidateDirectory } = require('./config');
const { readCandidates } = require('./candidate-reader');
const { runDtpCli } = require('./cli/dtp-cli');
const { runAutologCli } = require('./cli/autolog-cli');
const { runAutologDailyCli } = require('./cli/autolog-run-cli');
const { runAutodiaryCli } = require('./cli/autodiary-cli');

async function main(argv = process.argv.slice(2), dependencies = {}) {
  const writeOutput = dependencies.write_output
    || ((value) => process.stdout.write(value));
  if (argv[0] === 'autodiary') {
    const result = await runAutodiaryCli(argv.slice(1), dependencies);
    writeOutput(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (argv[0] === 'autolog') {
    const result = argv[1] === 'run-daily'
      ? await runAutologDailyCli(argv.slice(1), dependencies)
      : await runAutologCli(argv.slice(1), dependencies);
    writeOutput(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (argv[0] === 'dtp') {
    const result = await runDtpCli(argv.slice(1), dependencies);
    writeOutput(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (argv.length !== 3 || argv[0] !== 'candidates' || argv[1] !== 'read') {
    writeOutput(`${JSON.stringify({
      ok: false,
      error_code: 'invalid_command',
      usage: 'node src/index.js autodiary preview|apply --day YYYY-MM-DD --candidates FILE --vault VAULT_DIR | candidates read YYYY-MM-DD | dtp generate YYYY-MM-DD [--output DIRECTORY] | autolog preview|apply ARTIFACT_FILE --vault VAULT_DIR | autolog run-daily --day YYYY-MM-DD --candidates CANDIDATE_FILE --vault VAULT_DIR --preview',
    }, null, 2)}\n`);
    return 1;
  }

  const result = await readCandidates(getCandidateDirectory(), argv[2]);
  writeOutput(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch(() => {
    process.stdout.write(`${JSON.stringify({
      ok: false,
      error_code: 'unexpected_error',
    }, null, 2)}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main };
