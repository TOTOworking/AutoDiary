#!/usr/bin/env node
'use strict';

const { runAutodiaryCli } = require('./cli/autodiary-cli');

async function main(argv = process.argv.slice(2), dependencies = {}) {
  const writeOutput = dependencies.write_output
    || ((value) => process.stdout.write(value));
  if (argv[0] === 'autodiary') {
    const result = await runAutodiaryCli(argv.slice(1), dependencies);
    writeOutput(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  writeOutput(`${JSON.stringify({
    ok: false,
    error_code: 'invalid_command',
    usage: 'node src/index.js autodiary preview|apply --day YYYY-MM-DD --candidates FILE --vault VAULT_DIR',
  }, null, 2)}\n`);
  return 1;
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
