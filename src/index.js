#!/usr/bin/env node
'use strict';

const { getCandidateDirectory } = require('./config');
const { readCandidates } = require('./candidate-reader');

async function main(argv = process.argv.slice(2)) {
  if (argv.length !== 3 || argv[0] !== 'candidates' || argv[1] !== 'read') {
    process.stdout.write(`${JSON.stringify({
      ok: false,
      error_code: 'invalid_command',
      usage: 'node src/index.js candidates read YYYY-MM-DD',
    }, null, 2)}\n`);
    return 1;
  }

  const result = await readCandidates(getCandidateDirectory(), argv[2]);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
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
