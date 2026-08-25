'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { main } = require('../src/index');
const { runAutologCli } = require('../src/cli/autolog-cli');

const ARTIFACT = path.join(__dirname, 'fixtures', 'dtp', 'sample.dtp.json');
const DOCS = {
  'health/habits.md': '<!-- autolog:module id="hydration_tracker" -->\nold\n<!-- /autolog:module -->',
  'health/exercise.md': '<!-- autolog:module id="exercise_tracker" -->\nold\n<!-- /autolog:module -->',
  'life/inventory.md': '<!-- autolog:module id="inventory" -->\nold\n<!-- /autolog:module -->',
};

async function vaultFixture(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-apply-'));
  for (const [relative, text] of Object.entries(DOCS)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  try { await callback(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('autolog apply updates modules and creates verified backups', async () => {
  await vaultFixture(async (vault) => {
    const chunks = [];
    const code = await main(['autolog', 'apply', ARTIFACT, '--vault', vault], {
      write_output: (chunk) => chunks.push(String(chunk)),
    });
    assert.equal(code, 0);
    const output = JSON.parse(chunks.join(''));
    assert.equal(output.ok, true);
    assert.equal(output.applied.length, 3);
    for (const [relative, original] of Object.entries(DOCS)) {
      assert.notEqual(await fs.readFile(path.join(vault, relative), 'utf8'), original);
      assert.equal(await fs.readFile(`${path.join(vault, relative)}.autolog.bak`, 'utf8'), original);
    }
  });
});

test('existing backup rejects apply without overwriting document or backup', async () => {
  await vaultFixture(async (vault) => {
    const target = path.join(vault, 'health/habits.md');
    await fs.writeFile(`${target}.autolog.bak`, 'existing backup');
    const before = await fs.readFile(target, 'utf8');
    const result = await runAutologCli(['apply', ARTIFACT, '--vault', vault]);
    assert.equal(result.error_code, 'backup_exists');
    assert.equal(await fs.readFile(target, 'utf8'), before);
    assert.equal(await fs.readFile(`${target}.autolog.bak`, 'utf8'), 'existing backup');
  });
});

test('apply rejects invalid artifacts and vaults safely', async () => {
  await vaultFixture(async (vault) => {
    const bad = path.join(vault, 'bad.json');
    const sensitive = 'private artifact contents';
    await fs.writeFile(bad, `{${sensitive}`);
    const invalidArtifact = await runAutologCli(['apply', bad, '--vault', vault]);
    assert.equal(invalidArtifact.error_code, 'invalid_artifact');
    assert.equal(JSON.stringify(invalidArtifact).includes(sensitive), false);
    assert.equal(JSON.stringify(invalidArtifact).includes(vault), false);
    assert.equal((await runAutologCli([
      'apply', ARTIFACT, '--vault', path.join(vault, 'missing'),
    ])).error_code, 'invalid_vault');
  });
});

test('writer validation failure leaves the original document unchanged', async () => {
  await vaultFixture(async (vault) => {
    const target = path.join(vault, 'health/habits.md');
    await fs.writeFile(target, 'no authorized marker');
    const result = await runAutologCli(['apply', ARTIFACT, '--vault', vault]);
    assert.equal(result.error_code, 'module_not_found');
    assert.equal(await fs.readFile(target, 'utf8'), 'no authorized marker');
    await assert.rejects(fs.access(`${target}.autolog.bak`));
  });
});
