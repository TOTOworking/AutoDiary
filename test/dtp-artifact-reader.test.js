'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readDtpArtifact } = require('../src/dtp-artifact-reader');
const { validateRouterInput } = require('../src/router/router-contract');

const FIXTURE = path.join(__dirname, 'fixtures', 'dtp', 'sample.dtp.json');

async function temporaryArtifact(content, callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-artifact-'));
  const filename = path.join(root, 'input.dtp.json');
  await fs.writeFile(filename, content, 'utf8');
  try {
    await callback(filename);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('artifact reader projects a valid artifact into Router input', async () => {
  const before = await fs.readFile(FIXTURE);
  const result = await readDtpArtifact(FIXTURE);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.input).sort(), ['logical_day', 'records', 'schema_version']);
  assert.equal(result.input.records.length, 3);
  assert.deepEqual(validateRouterInput(result.input), { ok: true });
  assert.deepEqual(await fs.readFile(FIXTURE), before);
});

test('artifact reader rejects malformed JSON without returning its contents', async () => {
  await temporaryArtifact('{secret malformed', async (filename) => {
    const result = await readDtpArtifact(filename);
    assert.equal(result.error_code, 'invalid_artifact');
    assert.equal(JSON.stringify(result).includes('secret'), false);
    assert.equal(JSON.stringify(result).includes(filename), false);
  });
});

test('artifact reader rejects wrong schema and missing records', async () => {
  for (const artifact of [
    { schema_version: 'dtp.v2', logical_day: '2026-08-25', records: [] },
    { schema_version: 'dtp.v1', logical_day: '2026-08-25' },
  ]) {
    await temporaryArtifact(JSON.stringify(artifact), async (filename) => {
      assert.equal((await readDtpArtifact(filename)).error_code, 'invalid_artifact');
    });
  }
});

test('artifact reader rejects records with missing or injected fields', async () => {
  const base = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const missing = structuredClone(base);
  delete missing.records[0].statement;
  const injected = structuredClone(base);
  injected.records[0].document = '../outside.md';
  for (const artifact of [missing, injected, { ...base, records: [null] }]) {
    await temporaryArtifact(JSON.stringify(artifact), async (filename) => {
      assert.equal((await readDtpArtifact(filename)).error_code, 'invalid_record');
    });
  }
});

test('artifact reader rejects unknown top-level authority fields', async () => {
  const base = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  await temporaryArtifact(JSON.stringify({
    ...base, document: '../outside.md',
  }), async (filename) => {
    assert.equal((await readDtpArtifact(filename)).error_code, 'invalid_artifact');
  });
});
