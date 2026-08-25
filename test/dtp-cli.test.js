'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { runDtpCli } = require('../src/cli/dtp-cli');
const { main } = require('../src/index');
const { createDeepSeekProvider } = require('../src/providers/deepseek-provider');
const { FakeDtpProvider } = require('./helpers/fake-dtp-provider');
const { reader, record } = require('./dtp-test-helpers');

const DAY = '2026-08-25';
const SECRET = 'cli-test-secret';

function memoryFilesystem() {
  const directories = [];
  const files = new Map();
  return {
    directories,
    files,
    async mkdir(directory) { directories.push(directory); },
    async writeFile(file, content) {
      if (files.has(file)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      files.set(file, content);
    },
  };
}

function successfulEnvelope(proposal) {
  return {
    object: 'response', id: 'resp_cli', model: 'deepseek-v4-flash', status: 'completed',
    output: [{
      type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: JSON.stringify(proposal) }],
    }],
  };
}

function dependencies(overrides = {}) {
  return {
    cwd: 'E:\\AutoLog',
    env: { DEEPSEEK_API_KEY: SECRET, AUTOLOG_CANDIDATE_DIR: 'E:\\Candidates' },
    read_candidates: async () => reader(),
    fs_impl: memoryFilesystem(),
    ...overrides,
  };
}

test('DTP CLI fails safely when the API key is missing', async () => {
  const filesystem = memoryFilesystem();
  const result = await runDtpCli(
    ['generate', DAY],
    dependencies({ env: {}, fs_impl: filesystem }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'missing_api_key');
  assert.equal(JSON.stringify(result).includes(SECRET), false);
  assert.equal(filesystem.files.size, 0);
});

test('index dispatches dtp generate and returns a nonzero safe failure', async () => {
  const writes = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
  try {
    const exitCode = await main(['dtp', 'generate', DAY], dependencies({ env: {} }));
    assert.equal(exitCode, 1);
  } finally {
    process.stdout.write = originalWrite;
  }
  const output = writes.join('');
  assert.equal(JSON.parse(output).error_code, 'missing_api_key');
  assert.equal(output.includes('stack'), false);
  assert.equal(output.includes(SECRET), false);
});

test('DTP CLI completes through DeepSeek transport with fake fetch and filesystem', async () => {
  const filesystem = memoryFilesystem();
  let fetchCalls = 0;
  const fakeFetch = async () => {
    fetchCalls += 1;
    return { status: 200, async json() { return successfulEnvelope({ records: [record()] }); } };
  };
  const result = await runDtpCli(
    ['generate', DAY, '--output', 'E:\\Artifacts'],
    dependencies({
      fs_impl: filesystem,
      create_provider: (config) => createDeepSeekProvider({ ...config, fetch_impl: fakeFetch }),
    }),
  );
  assert.equal(result.ok, true);
  assert.equal(fetchCalls, 1);
  assert.equal(filesystem.files.size, 1);
  const artifact = [...filesystem.files.values()][0];
  assert.equal(artifact.includes(SECRET), false);
  assert.equal(JSON.parse(artifact).logical_day, DAY);
});

test('DTP CLI reports invalid or missing Candidate input without an artifact', async () => {
  for (const readerResult of [
    { ok: false, error_code: 'invalid_candidate_file', reason: 'invalid candidate' },
    reader([], { source_status: 'missing', source_sha256: null }),
  ]) {
    const filesystem = memoryFilesystem();
    const result = await runDtpCli(['generate', DAY], dependencies({
      fs_impl: filesystem, read_candidates: async () => readerResult,
    }));
    assert.equal(result.ok, false);
    assert.equal(filesystem.files.size, 0);
  }
});

test('DTP CLI contains provider failure and writes no artifact', async () => {
  const filesystem = memoryFilesystem();
  const result = await runDtpCli(['generate', DAY], dependencies({
    fs_impl: filesystem,
    create_provider: () => new FakeDtpProvider(null, {
      error: new Error(`${SECRET} evidence`),
    }),
  }));
  assert.deepEqual(result, {
    ok: false, error_code: 'provider_failed', reason: 'provider generation failed',
  });
  assert.equal(JSON.stringify(result).includes(SECRET), false);
  assert.equal(filesystem.files.size, 0);
});

test('DTP CLI rejects invalid proposals and writes no artifact', async () => {
  const filesystem = memoryFilesystem();
  const result = await runDtpCli(['generate', DAY], dependencies({
    fs_impl: filesystem,
    create_provider: () => new FakeDtpProvider({ records: [] }),
  }));
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'invalid_proposal');
  assert.equal(filesystem.files.size, 0);
});

test('DTP CLI never writes artifacts inside the Candidate directory', async () => {
  const filesystem = memoryFilesystem();
  const result = await runDtpCli(
    ['generate', DAY, '--output', path.join('E:\\Candidates', 'dtp-output')],
    dependencies({ fs_impl: filesystem }),
  );
  assert.equal(result.error_code, 'invalid_output_path');
  assert.equal(filesystem.files.size, 0);
});
