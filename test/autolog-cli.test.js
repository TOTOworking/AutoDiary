'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { main } = require('../src/index');
const { runAutologCli } = require('../src/cli/autolog-cli');

const ARTIFACT = path.join(__dirname, 'fixtures', 'dtp', 'sample.dtp.json');
const DOCUMENTS = {
  'health/habits.md': '<!-- autolog:module id="hydration_tracker" -->\nold\n<!-- /autolog:module -->',
  'health/exercise.md': '<!-- autolog:module id="exercise_tracker" -->\nold\n<!-- /autolog:module -->',
  'life/inventory.md': '<!-- autolog:module id="inventory" -->\nold\n<!-- /autolog:module -->',
};

async function withVault(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-preview-'));
  for (const [relative, content] of Object.entries(DOCUMENTS)) {
    const filename = path.join(root, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content, 'utf8');
  }
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function snapshot(root) {
  const result = {};
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(full);
      else result[path.relative(root, full)] = await fs.readFile(full, 'utf8');
    }
  }
  await visit(root);
  return result;
}

async function captureMain(argv) {
  const chunks = [];
  const exitCode = await main(argv, {
    write_output(chunk) { chunks.push(String(chunk)); },
  });
  return { exitCode, output: chunks.join('') };
}

test('autolog preview CLI runs the complete dry-run flow', async () => {
  await withVault(async (vault) => {
    const before = await snapshot(vault);
    const { exitCode, output } = await captureMain([
      'autolog', 'preview', ARTIFACT, '--vault', vault,
    ]);
    assert.equal(exitCode, 0);
    assert.deepEqual(JSON.parse(output), {
      ok: true,
      dry_run: true,
      intents: [
        { module_id: 'hydration_tracker', document: 'health/habits.md' },
        { module_id: 'exercise_tracker', document: 'health/exercise.md' },
        { module_id: 'inventory', document: 'life/inventory.md' },
      ],
    });
    assert.deepEqual(await snapshot(vault), before);
    assert.equal(Object.keys(before).some((name) => name.endsWith('.autolog.bak')), false);
  });
});

test('autolog preview requires explicit artifact and vault arguments', async () => {
  for (const argv of [
    ['preview'],
    ['preview', ARTIFACT],
    ['preview', ARTIFACT, '--vault'],
  ]) {
    const result = await runAutologCli(argv);
    assert.equal(result.error_code, 'invalid_command');
  }
});

test('autolog preview rejects missing paths and non-JSON artifacts', async () => {
  await withVault(async (vault) => {
    assert.equal((await runAutologCli([
      'preview', path.join(vault, 'missing.json'), '--vault', vault,
    ])).error_code, 'invalid_artifact');
    assert.equal((await runAutologCli([
      'preview', ARTIFACT, '--vault', path.join(vault, 'missing'),
    ])).error_code, 'invalid_vault');
    const textFile = path.join(vault, 'artifact.txt');
    await fs.writeFile(textFile, '{}');
    assert.equal((await runAutologCli([
      'preview', textFile, '--vault', vault,
    ])).error_code, 'invalid_artifact');
  });
});

test('autolog preview contains malformed artifact content and creates no backup', async () => {
  await withVault(async (vault) => {
    const artifact = path.join(vault, 'malformed.json');
    const secret = 'private artifact payload';
    await fs.writeFile(artifact, `{${secret}`, 'utf8');
    const before = await snapshot(vault);
    const result = await runAutologCli(['preview', artifact, '--vault', vault]);
    assert.equal(result.error_code, 'invalid_artifact');
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(JSON.stringify(result).includes(vault), false);
    assert.deepEqual(await snapshot(vault), before);
    assert.equal(Object.keys(before).some((name) => name.endsWith('.autolog.bak')), false);
  });
});
