'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runDaily } = require('../src/runner/daily-runner');
const { parseRunDailyArgs, runAutologDailyCli } = require('../src/cli/autolog-run-cli');

const DAY = '2026-08-25';
const CANDIDATE = { id: 'ce_123e4567-e89b-12d3-a456-426614174000', captured_at: '2026-08-25T10:00:00+08:00', claim: '今天喝水', evidence: '今天喝水', when: '今天' };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-daily-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const candidateFile = path.join(root, 'explicit-candidates.jsonl');
  const vault = path.join(root, 'vault');
  const vaultFile = path.join(vault, 'sentinel.md');
  await fs.writeFile(candidateFile, `${JSON.stringify(CANDIDATE)}\n`);
  await fs.mkdir(vault);
  await fs.writeFile(vaultFile, 'unchanged vault content\n');
  return { root, candidateFile, vault, vaultFile, config: { logical_day: DAY, candidate_file: candidateFile, vault_directory: vault, state_root: path.join(root, 'state', 'automation'), dtp_directory: path.join(root, 'state', 'dtp'), lock_path: path.join(root, 'state', 'automation', 'locks', 'autolog.lock') } };
}

function harness(root, overrides = {}) {
  const stages = [];
  let released = 0;
  let applyCalls = 0;
  let readerPasses = 0;
  const state = {
    async createRun() { stages.push('created'); return { ok: true }; },
    async advanceRun(day, stage) { stages.push(stage); return { ok: true }; },
    async failRun(day, code) { stages.push(`failed:${code}`); return { ok: true }; },
  };
  const artifactFile = path.join(root, 'fake.dtp.json');
  const dependencies = {
    random_uuid: () => '123e4567-e89b-12d3-a456-426614174000',
    create_lock: async () => ({ ok: true, lock: { token: true } }),
    release_lock: async () => { released += 1; return { ok: true }; },
    create_state_store: () => state,
    run_dtp: async (argv, dtpDependencies) => {
      const readerResult = await dtpDependencies.read_candidates();
      assert.equal(readerResult.candidate_count, 1);
      readerPasses += 1;
      await fs.writeFile(artifactFile, JSON.stringify({ processing_key: `pk_${'a'.repeat(64)}` }));
      return { ok: true, artifact_file: artifactFile };
    },
    read_artifact: async () => ({ ok: true, input: { schema_version: 'dtp.v1', logical_day: DAY, records: [] } }),
    route: () => ({ ok: true, intents: [{ document: 'health/habits.md', module_id: 'hydration_tracker', operation: 'replace_module_content', content: '- [x] 喝水' }] }),
    create_writer: () => ({ execute: async (intent, options) => {
      if (options.dry_run !== true) applyCalls += 1;
      return { ok: true, changed: true, document: intent.document, module_id: intent.module_id, before: 'old', after: intent.content };
    } }),
    ...overrides,
  };
  return { dependencies, stages, released: () => released, applyCalls: () => applyCalls, readerPasses: () => readerPasses, state };
}

test('complete flow reaches previewed with all checkpoints and no apply/network', async (t) => {
  const f = await fixture(t);
  const h = harness(f.root);
  const originalFetch = globalThis.fetch;
  let network = 0;
  globalThis.fetch = async () => { network += 1; throw new Error('forbidden'); };
  try {
    const result = await runDaily(f.config, h.dependencies);
    assert.equal(result.ok, true);
    assert.equal(result.stage, 'previewed');
    assert.deepEqual(h.stages, ['created', 'source_loaded', 'candidates_built', 'dtp_generated', 'routed', 'previewed']);
    assert.equal(h.released(), 1);
    assert.equal(h.applyCalls(), 0);
    assert.equal(network, 0);
    assert.equal(h.readerPasses(), 1);
    assert.equal(await fs.readFile(f.candidateFile, 'utf8'), `${JSON.stringify(CANDIDATE)}\n`);
    assert.equal(await fs.readFile(f.vaultFile, 'utf8'), 'unchanged vault content\n');
    await assert.rejects(fs.access(path.join(f.root, 'state', 'candidates')));
  } finally { globalThis.fetch = originalFetch; }
});

test('existing lock stops before state or source work', async (t) => {
  const f = await fixture(t);
  const h = harness(f.root, { create_lock: async () => ({ ok: false, error_code: 'lock_exists', reason: 'run lock already exists' }) });
  assert.equal((await runDaily(f.config, h.dependencies)).error_code, 'lock_exists');
  assert.deepEqual(h.stages, []);
});

test('Runner does not call the legacy Adapter or Source Ledger', async (t) => {
  const f = await fixture(t);
  const h = harness(f.root, {
    adapt_export: () => { throw new Error('legacy Adapter must not be called'); },
    create_ledger: () => { throw new Error('Source Ledger must not be called'); },
  });
  const result = await runDaily(f.config, h.dependencies);
  assert.equal(result.ok, true);
  assert.equal(result.candidate_count, 1);
});

for (const [name, override, code] of [
  ['DTP', { run_dtp: async () => ({ ok: false, error_code: 'provider_failed', reason: 'provider failed' }) }, 'provider_failed'],
  ['router', { route: () => ({ ok: false, error_code: 'unrouted_record', reason: 'unrouted' }) }, 'unrouted_record'],
  ['writer preview', { create_writer: () => ({ execute: async () => ({ ok: false, error_code: 'module_not_found', reason: 'missing' }) }) }, 'module_not_found'],
]) {
  test(`${name} failure records failed state and releases lock`, async (t) => {
    const f = await fixture(t);
    const h = harness(f.root, override);
    const result = await runDaily(f.config, h.dependencies);
    assert.equal(result.error_code, code);
    assert.equal(h.stages.at(-1), `failed:${code}`);
    assert.equal(h.released(), 1);
    assert.equal(h.applyCalls(), 0);
  });
}

test('CLI requires explicit preview and explicit ordered inputs', () => {
  assert.deepEqual(parseRunDailyArgs(['run-daily', '--day', DAY, '--candidates', 'x.jsonl', '--vault', 'vault', '--preview']), { logical_day: DAY, candidate_file: 'x.jsonl', vault_directory: 'vault' });
  assert.equal(parseRunDailyArgs(['run-daily', '--day', DAY, '--source', 'x.jsonl', '--vault', 'vault', '--preview']), null);
  assert.equal(parseRunDailyArgs(['run-daily', '--day', DAY, '--candidates', 'x.jsonl', '--vault', 'vault']), null);
});

test('--candidates reaches the Daily Runner while --source is rejected', async (t) => {
  const f = await fixture(t);
  let received;
  const result = await runAutologDailyCli(
    ['run-daily', '--day', DAY, '--candidates', f.candidateFile, '--vault', f.vault, '--preview'],
    { cwd: f.root, run_daily: async (config) => { received = config; return { ok: true }; } },
  );
  assert.equal(result.ok, true);
  assert.equal(received.candidate_file, f.candidateFile);
  assert.equal((await runAutologDailyCli(
    ['run-daily', '--day', DAY, '--source', f.candidateFile, '--vault', f.vault, '--preview'],
    { cwd: f.root },
  )).error_code, 'invalid_command');
});

test('missing and invalid Candidate files fail safely and release the lock', async (t) => {
  const f = await fixture(t);
  await fs.unlink(f.candidateFile);
  let h = harness(f.root);
  let result = await runDaily(f.config, h.dependencies);
  assert.equal(result.error_code, 'candidate_not_found');
  assert.equal(h.released(), 1);

  await fs.writeFile(f.candidateFile, '{not-json}\n');
  h = harness(f.root);
  result = await runDaily(f.config, h.dependencies);
  assert.equal(result.error_code, 'invalid_candidate_file');
  assert.equal(h.released(), 1);
});
