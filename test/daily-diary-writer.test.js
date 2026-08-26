'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createDailyDiaryWriter } = require('../src/diary/daily-diary-writer');
const { validateDiaryWrite } = require('../src/diary/writer-contract');

const INPUT = {
  document: 'Daily/2026-08-25.md',
  markdown: '# 2026-08-25\n\n09:05\n\n今天喝了两升多的水。\n',
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodiary-writer-'));
  const daily = path.join(root, 'Daily');
  await fs.mkdir(daily);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return {
    root,
    daily,
    target: path.join(daily, '2026-08-25.md'),
    writer: createDailyDiaryWriter({ authorized_root: root }),
  };
}

test('writer config and daily write input are closed and fail safe', () => {
  for (const config of [
    {},
    { authorized_root: 'relative' },
    { authorized_root: path.resolve('vault'), extra: true },
  ]) {
    assert.throws(
      () => createDailyDiaryWriter(config),
      (error) => error.code === 'invalid_writer_config'
        && !Object.prototype.hasOwnProperty.call(error, 'stack'),
    );
  }

  assert.equal(validateDiaryWrite(INPUT), null);
  for (const input of [
    { ...INPUT, extra: true },
    { ...INPUT, markdown: null },
    { ...INPUT, document: 'Daily/file.txt' },
  ]) {
    assert.equal(validateDiaryWrite(input), 'invalid_diary_write');
  }
  for (const document of [
    '../outside.md',
    'Daily/../outside.md',
    './Daily/day.md',
    '/outside.md',
    'C:\\outside.md',
    '\\\\server\\share\\outside.md',
  ]) {
    assert.equal(
      validateDiaryWrite({ ...INPUT, document }),
      'path_not_authorized',
    );
  }
});

test('dry run reports a new document without writing or creating a backup', async (t) => {
  const { target, writer } = await fixture(t);
  assert.deepEqual(await writer.execute(INPUT, { dry_run: true }), {
    ok: true,
    changed: true,
    document: INPUT.document,
  });
  await assert.rejects(fs.access(target));
  await assert.rejects(fs.access(`${target}.autodiary.bak`));
});

test('creates a new daily document with exact Markdown bytes', async (t) => {
  const { target, writer } = await fixture(t);
  assert.deepEqual(await writer.execute(INPUT), {
    ok: true,
    changed: true,
    document: INPUT.document,
  });
  assert.deepEqual(await fs.readFile(target), Buffer.from(INPUT.markdown, 'utf8'));
  await assert.rejects(fs.access(`${target}.autodiary.bak`));
});

test('replaces an existing document after creating and verifying a backup', async (t) => {
  const { target, writer } = await fixture(t);
  const original = Buffer.from('# old\r\n\r\n原始内容\r\n', 'utf8');
  await fs.writeFile(target, original);

  const result = await writer.execute(INPUT);
  assert.equal(result.ok, true);
  assert.deepEqual(await fs.readFile(target), Buffer.from(INPUT.markdown, 'utf8'));
  assert.deepEqual(await fs.readFile(`${target}.autodiary.bak`), original);
});

test('unchanged Markdown performs no write or backup', async (t) => {
  const { target, writer } = await fixture(t);
  await fs.writeFile(target, INPUT.markdown, 'utf8');

  assert.deepEqual(await writer.execute(INPUT), {
    ok: true,
    changed: false,
    document: INPUT.document,
  });
  assert.equal(await fs.readFile(target, 'utf8'), INPUT.markdown);
  await assert.rejects(fs.access(`${target}.autodiary.bak`));
});

test('repeated changed applies create unique backups without overwriting history', async (t) => {
  const { target, writer } = await fixture(t);
  const versions = ['first', 'second', 'third'];
  await fs.writeFile(target, versions[0], 'utf8');

  for (const markdown of [...versions.slice(1), INPUT.markdown]) {
    const result = await writer.execute({ ...INPUT, markdown });
    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
  }

  const backupNames = (await fs.readdir(path.dirname(target)))
    .filter((name) => name.startsWith(`${path.basename(target)}.autodiary`))
    .sort();
  assert.equal(backupNames.length, 3);
  assert.equal(backupNames.includes(`${path.basename(target)}.autodiary.bak`), true);
  const backupContents = await Promise.all(
    backupNames.map((name) => fs.readFile(path.join(path.dirname(target), name), 'utf8')),
  );
  assert.deepEqual(new Set(backupContents), new Set(versions));
  assert.equal(await fs.readFile(target, 'utf8'), INPUT.markdown);
});

test('atomic replacement failure preserves the original document', async (t) => {
  const { root, target } = await fixture(t);
  const original = Buffer.from('old', 'utf8');
  await fs.writeFile(target, original);
  const failingFs = Object.create(fs);
  failingFs.rename = async () => { throw new Error('simulated rename failure'); };
  const writer = createDailyDiaryWriter(
    { authorized_root: root },
    { fs_impl: failingFs, random_uuid: () => 'test-id' },
  );

  const result = await writer.execute(INPUT);
  assert.equal(result.error_code, 'write_failed');
  assert.deepEqual(await fs.readFile(target), original);
  assert.deepEqual(await fs.readFile(`${target}.autodiary.bak`), original);
});

test('rejects missing parents and symlink escapes without leaking Vault paths', async (t) => {
  const { root, daily, writer } = await fixture(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'autodiary-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));

  const missing = await writer.execute({
    document: 'Missing/day.md',
    markdown: 'secret body',
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error_code, 'path_not_authorized');
  assert.equal(JSON.stringify(missing).includes(root), false);
  assert.equal(JSON.stringify(missing).includes('secret body'), false);

  const link = path.join(daily, 'escape');
  try {
    await fs.symlink(outside, link, 'junction');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return;
    throw error;
  }
  const escaped = await writer.execute({
    document: 'Daily/escape/outside.md',
    markdown: 'secret body',
  });
  assert.equal(escaped.error_code, 'path_not_authorized');
  await assert.rejects(fs.access(path.join(outside, 'outside.md')));
});

test('does not interpret or modify Markdown content', async (t) => {
  const { target, writer } = await fixture(t);
  const markdown = [
    '# exact title',
    '',
    'planned / uncertain',
    '#tag',
    '<!-- marker-like text -->',
    '尾部空格  ',
    '',
  ].join('\n');

  const result = await writer.execute({ ...INPUT, markdown });
  assert.equal(result.ok, true);
  assert.equal(await fs.readFile(target, 'utf8'), markdown);
});
