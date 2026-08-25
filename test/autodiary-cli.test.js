'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { main } = require('../src/index');
const {
  parseAutodiaryArgs,
  runAutodiaryCli,
} = require('../src/cli/autodiary-cli');

const DAY = '2026-08-25';

function candidate(id, capturedAt, claim) {
  return {
    id,
    captured_at: capturedAt,
    claim,
    evidence: 'private evidence',
  };
}

async function fixture(t, candidateLines) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodiary-cli-'));
  const vault = path.join(root, 'vault');
  const daily = path.join(vault, 'Daily');
  const candidateFile = path.join(root, 'candidates.jsonl');
  await fs.mkdir(daily, { recursive: true });
  await fs.writeFile(
    candidateFile,
    `${candidateLines.map(JSON.stringify).join('\n')}\n`,
    'utf8',
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return {
    root,
    vault,
    candidateFile,
    document: path.join(daily, `${DAY}.md`),
  };
}

function args(command, candidateFile, vault) {
  return [
    command,
    '--day',
    DAY,
    '--candidates',
    candidateFile,
    '--vault',
    vault,
  ];
}

test('argument contract requires an explicit command, day, Candidate file, and Vault', () => {
  assert.deepEqual(parseAutodiaryArgs(args('preview', 'input.jsonl', 'vault')), {
    command: 'preview',
    logical_day: DAY,
    candidate_file: 'input.jsonl',
    vault_directory: 'vault',
  });
  assert.equal(parseAutodiaryArgs(args('apply', 'input.jsonl', 'vault')).command, 'apply');
  for (const argv of [
    [],
    ['preview'],
    args('generate', 'input.jsonl', 'vault'),
    ['preview', '--day', DAY, '--vault', 'vault', '--candidates', 'input.jsonl'],
    ['preview', '--day', '2026-02-30', '--candidates', 'input.jsonl', '--vault', 'vault'],
  ]) {
    assert.equal(parseAutodiaryArgs(argv), null);
  }
});

test('preview runs Reader to Builder to Daily Writer without creating files', async (t) => {
  const input = [
    candidate(
      'ce_223e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T18:00:00+08:00',
      '晚上散了步。',
    ),
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T09:00:00+08:00',
      '早上喝了水。',
    ),
  ];
  const { vault, candidateFile, document } = await fixture(t, input);

  assert.deepEqual(await runAutodiaryCli(args('preview', candidateFile, vault)), {
    ok: true,
    command: 'preview',
    dry_run: true,
    logical_day: DAY,
    candidate_count: 2,
    document: `Daily/${DAY}.md`,
    changed: true,
  });
  await assert.rejects(fs.access(document));
  await assert.rejects(fs.access(`${document}.autodiary.bak`));
});

test('apply writes exact deterministic Builder Markdown through the Daily Writer', async (t) => {
  const input = [
    candidate(
      'ce_223e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T18:00:00+08:00',
      '晚上散了步。',
    ),
    candidate(
      'ce_123e4567-e89b-12d3-a456-426614174000',
      '2026-08-25T09:00:00+08:00',
      '早上喝了水。',
    ),
  ];
  const { vault, candidateFile, document } = await fixture(t, input);

  const result = await runAutodiaryCli(args('apply', candidateFile, vault));
  assert.equal(result.ok, true);
  assert.equal(result.command, 'apply');
  assert.equal(result.dry_run, false);
  assert.equal(
    await fs.readFile(document, 'utf8'),
    [
      `# ${DAY}`,
      '',
      '- 09:00 早上喝了水。',
      '- 18:00 晚上散了步。',
      '',
    ].join('\n'),
  );
});

test('invalid Candidate input fails before Builder output or Writer mutation', async (t) => {
  const { vault, candidateFile, document } = await fixture(t, []);
  const secret = 'private malformed candidate';
  await fs.writeFile(candidateFile, `{${secret}\n`, 'utf8');

  const result = await runAutodiaryCli(args('apply', candidateFile, vault));
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'invalid_candidate_file');
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes(vault), false);
  await assert.rejects(fs.access(document));
});

test('missing explicit paths and Writer failures return safe errors', async (t) => {
  const input = [candidate(
    'ce_123e4567-e89b-12d3-a456-426614174000',
    '2026-08-25T09:00:00+08:00',
    '不会泄露的正文。',
  )];
  const { root, vault, candidateFile } = await fixture(t, input);

  assert.equal((await runAutodiaryCli(
    args('preview', path.join(root, 'missing.jsonl'), vault),
  )).error_code, 'candidate_not_found');
  assert.equal((await runAutodiaryCli(
    args('preview', candidateFile, path.join(root, 'missing-vault')),
  )).error_code, 'invalid_vault');

  const failed = await runAutodiaryCli(args('apply', candidateFile, vault), {
    create_diary_writer: () => ({
      execute: async () => ({
        ok: false,
        error_code: 'write_failed',
        reason: '不会泄露的正文。',
      }),
    }),
  });
  assert.equal(failed.error_code, 'write_failed');
  assert.equal(JSON.stringify(failed).includes('不会泄露的正文。'), false);
});

test('CLI orchestration has no DTP, DeepSeek, Router, Module, or legacy Writer dependency', async (t) => {
  const input = [candidate(
    'ce_123e4567-e89b-12d3-a456-426614174000',
    '2026-08-25T09:00:00+08:00',
    '只经过新链路。',
  )];
  const { vault, candidateFile } = await fixture(t, input);
  const calls = [];

  const result = await runAutodiaryCli(args('preview', candidateFile, vault), {
    read_candidate_file: async () => {
      calls.push('reader');
      return {
        ok: true,
        logical_day: DAY,
        source_file: candidateFile,
        source_status: 'present',
        source_sha256: 'a'.repeat(64),
        candidate_count: 1,
        candidates: input,
      };
    },
    build_diary: (readerResult) => {
      calls.push('builder');
      assert.equal(readerResult.candidates, input);
      return {
        ok: true,
        schema_version: 'autodiary.daily-markdown.v1',
        logical_day: DAY,
        candidate_count: 1,
        markdown: `# ${DAY}\n`,
      };
    },
    create_diary_writer: () => {
      calls.push('writer:create');
      return {
        execute: async (writeInput, options) => {
          calls.push('writer:execute');
          assert.deepEqual(writeInput, {
            document: `Daily/${DAY}.md`,
            markdown: `# ${DAY}\n`,
          });
          assert.deepEqual(options, { dry_run: true });
          return { ok: true, changed: true, document: writeInput.document };
        },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['reader', 'builder', 'writer:create', 'writer:execute']);
});

test('CLI rejects non-closed Builder and Writer success wrappers', async (t) => {
  const input = [candidate(
    'ce_123e4567-e89b-12d3-a456-426614174000',
    '2026-08-25T09:00:00+08:00',
    '边界测试。',
  )];
  const { vault, candidateFile } = await fixture(t, input);

  const invalidDiary = await runAutodiaryCli(args('preview', candidateFile, vault), {
    build_diary: () => ({
      ok: true,
      schema_version: 'autodiary.daily-markdown.v1',
      logical_day: DAY,
      candidate_count: 1,
      markdown: `# ${DAY}\n`,
      processing_key: 'forbidden',
    }),
  });
  assert.equal(invalidDiary.error_code, 'invalid_diary_output');

  const invalidWriter = await runAutodiaryCli(args('preview', candidateFile, vault), {
    create_diary_writer: () => ({
      execute: async () => ({
        ok: true,
        changed: true,
        document: `Daily/${DAY}.md`,
        module_id: 'forbidden',
      }),
    }),
  });
  assert.equal(invalidWriter.error_code, 'invalid_writer_response');
});

test('index dispatches autodiary preview and prints only the safe result', async (t) => {
  const input = [candidate(
    'ce_123e4567-e89b-12d3-a456-426614174000',
    '2026-08-25T09:00:00+08:00',
    'CLI 输出不包含正文。',
  )];
  const { vault, candidateFile } = await fixture(t, input);
  const chunks = [];

  const exitCode = await main([
    'autodiary',
    ...args('preview', candidateFile, vault),
  ], {
    write_output: (chunk) => chunks.push(chunk),
  });
  const output = chunks.join('');
  assert.equal(exitCode, 0);
  assert.equal(JSON.parse(output).command, 'preview');
  assert.equal(output.includes('CLI 输出不包含正文。'), false);
  assert.equal(output.includes('private evidence'), false);
});
