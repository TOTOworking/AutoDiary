'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createObsidianWriter, validateWriteIntent } = require('../src/obsidian-writer');

const INTENT = {
  document: 'habits/2026-08.md',
  module_id: 'daily_hydration',
  operation: 'replace_module_content',
  content: 'new content',
};

async function fixture(text, callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-writer-'));
  const directory = path.join(root, 'habits');
  const document = path.join(directory, '2026-08.md');
  await fs.mkdir(directory);
  await fs.writeFile(document, text, 'utf8');
  try {
    await callback({ root, document, writer: createObsidianWriter({ authorized_root: root }) });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('writer config and Write Intent V1 are closed and fail safe', () => {
  for (const config of [{}, { authorized_root: 'relative' }, {
    authorized_root: path.resolve('vault'), extra: true,
  }]) {
    assert.throws(
      () => createObsidianWriter(config),
      (error) => error.code === 'invalid_writer_config'
        && !Object.prototype.hasOwnProperty.call(error, 'stack'),
    );
  }
  assert.equal(validateWriteIntent(INTENT), null);
  for (const intent of [
    { ...INTENT, extra: true },
    { ...INTENT, module_id: 'bad id' },
    { ...INTENT, operation: 'append' },
    { ...INTENT, content: null },
    { ...INTENT, document: 'habits/file.txt' },
  ]) assert.equal(validateWriteIntent(intent), 'invalid_write_intent');
  for (const document of [
    '../outside.md', 'habits/../outside.md', '/outside.md',
    'C:\\outside.md', '\\\\server\\share\\outside.md',
  ]) assert.equal(validateWriteIntent({ ...INTENT, document }), 'path_not_authorized');
});

test('dry run returns only module before and after without writing', async () => {
  const original = [
    '---', 'cssclasses: [dashboard]', '---',
    '<!-- autolog:module id="daily_hydration" -->',
    'old 💧', '<!-- /autolog:module -->',
    '%% Dataview, Meta Bind, Tasks, Templater stay untouched %%',
  ].join('\n');
  await fixture(original, async ({ document, writer }) => {
    const result = await writer.execute({ ...INTENT, content: 'new 💧\n- [ ] water' }, {
      dry_run: true,
    });
    assert.deepEqual(result, {
      ok: true, changed: true, document: INTENT.document,
      module_id: INTENT.module_id, before: 'old 💧', after: 'new 💧\n- [ ] water',
    });
    assert.equal(await fs.readFile(document, 'utf8'), original);
    await assert.rejects(fs.access(`${document}.autolog.bak`));
  });
});

test('unchanged content performs no write or backup', async () => {
  const original = '<!-- autolog:module id="daily_hydration" -->\nsame\n<!-- /autolog:module -->\n';
  await fixture(original, async ({ document, writer }) => {
    assert.deepEqual(await writer.execute({ ...INTENT, content: 'same' }), {
      ok: true, changed: false, document: INTENT.document, module_id: INTENT.module_id,
    });
    assert.equal(await fs.readFile(document, 'utf8'), original);
    await assert.rejects(fs.access(`${document}.autolog.bak`));
  });
});

test('apply preserves CRLF, markers, BOM, and all unrelated bytes', async () => {
  const text = [
    '---', 'tags: [测试]', '---',
    '<!-- autolog:module id="other" -->', 'other', '<!-- /autolog:module -->',
    '<!-- autolog:module id="daily_hydration" -->', 'old', '<!-- /autolog:module -->',
    '<div class="unchanged">✅</div>',
  ].join('\r\n');
  await fixture(text, async ({ document, writer }) => {
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    await fs.writeFile(document, original);
    const result = await writer.execute({ ...INTENT, content: 'line 1\nline 2' });
    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    const written = await fs.readFile(document);
    const expectedText = text.replace(
      '<!-- autolog:module id="daily_hydration" -->\r\nold\r\n<!-- /autolog:module -->',
      '<!-- autolog:module id="daily_hydration" -->\r\nline 1\r\nline 2\r\n<!-- /autolog:module -->',
    );
    assert.deepEqual(written, Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(expectedText),
    ]));
    assert.deepEqual(await fs.readFile(`${document}.autolog.bak`), original);
  });
});

test('marker failures are classified and never write', async () => {
  const cases = [
    ['plain text', 'module_not_found'],
    ['<!-- autolog:module id="daily_hydration" -->\nopen', 'invalid_module_markers'],
    ['<!-- /autolog:module -->', 'invalid_module_markers'],
    [[
      '<!-- autolog:module id="daily_hydration" -->', 'one',
      '<!-- /autolog:module -->',
      '<!-- autolog:module id="daily_hydration" -->', 'two',
      '<!-- /autolog:module -->',
    ].join('\n'), 'duplicate_module'],
    [[
      '<!-- autolog:module id="daily_hydration" -->',
      '<!-- autolog:module id="nested" -->',
      '<!-- /autolog:module -->', '<!-- /autolog:module -->',
    ].join('\n'), 'invalid_module_markers'],
  ];
  for (const [original, errorCode] of cases) {
    await fixture(original, async ({ document, writer }) => {
      const result = await writer.execute(INTENT);
      assert.equal(result.error_code, errorCode);
      assert.equal(await fs.readFile(document, 'utf8'), original);
      await assert.rejects(fs.access(`${document}.autolog.bak`));
    });
  }
});

test('missing documents and unauthorized paths fail without leaking absolute paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-writer-'));
  try {
    const writer = createObsidianWriter({ authorized_root: root });
    for (const intent of [
      INTENT,
      { ...INTENT, document: '../outside.md' },
    ]) {
      const result = await writer.execute(intent);
      assert.equal(result.ok, false);
      assert.equal(JSON.stringify(result).includes(root), false);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('existing backup blocks apply without changing the document', async () => {
  const original = '<!-- autolog:module id="daily_hydration" -->\nold\n<!-- /autolog:module -->';
  await fixture(original, async ({ document, writer }) => {
    await fs.writeFile(`${document}.autolog.bak`, 'existing');
    const result = await writer.execute(INTENT);
    assert.equal(result.error_code, 'backup_exists');
    assert.equal(await fs.readFile(document, 'utf8'), original);
    assert.equal(await fs.readFile(`${document}.autolog.bak`, 'utf8'), 'existing');
  });
});

test('atomic replace failure leaves the original document intact', async () => {
  const original = '<!-- autolog:module id="daily_hydration" -->\nold\n<!-- /autolog:module -->';
  await fixture(original, async ({ root, document }) => {
    const failingFs = Object.create(fs);
    failingFs.rename = async () => { throw new Error('simulated rename failure'); };
    const writer = createObsidianWriter(
      { authorized_root: root },
      { fs_impl: failingFs },
    );
    const result = await writer.execute(INTENT);
    assert.equal(result.error_code, 'write_failed');
    assert.equal(await fs.readFile(document, 'utf8'), original);
    assert.equal(await fs.readFile(`${document}.autolog.bak`, 'utf8'), original);
  });
});
