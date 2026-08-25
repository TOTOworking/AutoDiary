'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runDtpDryRun } = require('../src/e2e/dtp-dry-run');
const { createObsidianWriter } = require('../src/obsidian-writer');

const ARTIFACT = path.join(__dirname, 'fixtures', 'dtp', 'sample.dtp.json');
const DOCUMENTS = {
  'health/habits.md': [
    '# Habits',
    '<!-- autolog:module id="hydration_tracker" -->',
    'old hydration',
    '<!-- /autolog:module -->',
  ].join('\n'),
  'health/exercise.md': [
    '# Exercise',
    '<!-- autolog:module id="exercise_tracker" -->',
    'old exercise',
    '<!-- /autolog:module -->',
  ].join('\n'),
  'life/inventory.md': [
    '# Inventory',
    '<!-- autolog:module id="inventory" -->',
    'old inventory',
    '<!-- /autolog:module -->',
  ].join('\n'),
};

async function listFiles(root) {
  const output = [];
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(full);
      else output.push(path.relative(root, full));
    }
  }
  await visit(root);
  return output.sort();
}

test('DTP artifact routes through Writer dry-run without creating or changing files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-e2e-'));
  try {
    for (const [relative, content] of Object.entries(DOCUMENTS)) {
      const filename = path.join(root, relative);
      await fs.mkdir(path.dirname(filename), { recursive: true });
      await fs.writeFile(filename, content, 'utf8');
    }
    const filesBefore = await listFiles(root);
    const artifactBefore = await fs.readFile(ARTIFACT);
    const writerCore = createObsidianWriter({ authorized_root: root });
    const calls = [];
    const writer = {
      async execute(intent, options) {
        calls.push({ intent: structuredClone(intent), options: structuredClone(options) });
        return writerCore.execute(intent, options);
      },
    };

    const result = await runDtpDryRun({ artifact_file: ARTIFACT, writer });

    assert.equal(result.ok, true);
    assert.equal(result.intents.length, 3);
    assert.equal(result.dry_run_results.length, 3);
    assert.deepEqual(result.intents.map((intent) => intent.module_id), [
      'hydration_tracker', 'exercise_tracker', 'inventory',
    ]);
    assert.equal(result.dry_run_results.every((item) => item.ok && item.changed), true);
    assert.equal(calls.every((call) => (
      Object.keys(call.options).length === 1 && call.options.dry_run === true
    )), true);
    assert.deepEqual(await listFiles(root), filesBefore);
    for (const [relative, content] of Object.entries(DOCUMENTS)) {
      assert.equal(await fs.readFile(path.join(root, relative), 'utf8'), content);
    }
    assert.deepEqual(await fs.readFile(ARTIFACT), artifactBefore);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('dry-run runner returns upstream failures without invoking Writer', async () => {
  let calls = 0;
  const writer = { async execute() { calls += 1; throw new Error('must not run'); } };
  const result = await runDtpDryRun({
    artifact_file: path.join(__dirname, 'fixtures', 'dtp', 'missing.json'),
    writer,
  });
  assert.equal(result.error_code, 'invalid_artifact');
  assert.equal(calls, 0);
});

test('dry-run runner rejects non-closed Writer results', async () => {
  const intent = {
    document: 'health/habits.md',
    module_id: 'hydration_tracker',
    operation: 'replace_module_content',
    content: '- [x] 喝水',
  };
  const result = await runDtpDryRun({
    artifact_file: 'synthetic.dtp.json',
    writer: {
      async execute() {
        return {
          ok: true, changed: true, document: intent.document,
          module_id: intent.module_id, before: 'old', after: 'new',
          full_document: 'must not cross the boundary',
        };
      },
    },
  }, {
    read_artifact: async () => ({
      ok: true, input: { schema_version: 'dtp.v1', logical_day: '2026-08-25', records: [] },
    }),
    route: () => ({ ok: true, intents: [intent] }),
  });
  assert.deepEqual(result, {
    ok: false,
    error_code: 'writer_dry_run_failed',
    reason: 'Writer dry run failed',
  });
});
