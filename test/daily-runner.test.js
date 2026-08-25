'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runDaily } = require('../src/runner/daily-runner');
const { parseRunDailyArgs } = require('../src/cli/autolog-run-cli');

const DAY = '2026-08-25';
const SOURCE = { export_schema_version: 'cyberboss.autolog-export.v1', conversation_id: 'c1', message_id: 'm1', occurred_at: '2026-08-25T10:00:00+08:00', speaker: 'user', text: '今天喝水', context: null };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autolog-daily-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourceFile = path.join(root, 'explicit-export.jsonl');
  const vault = path.join(root, 'vault');
  await fs.writeFile(sourceFile, `${JSON.stringify(SOURCE)}\n`);
  await fs.mkdir(vault);
  return { root, sourceFile, vault, config: { logical_day: DAY, source_file: sourceFile, vault_directory: vault, state_root: path.join(root, 'state', 'automation'), candidate_directory: path.join(root, 'state', 'candidates'), dtp_directory: path.join(root, 'state', 'dtp'), lock_path: path.join(root, 'state', 'automation', 'locks', 'autolog.lock') } };
}

function harness(root, overrides = {}) {
  const stages = [];
  const ledgerWrites = [];
  let released = 0;
  let applyCalls = 0;
  const state = {
    async createRun() { stages.push('created'); return { ok: true }; },
    async advanceRun(day, stage) { stages.push(stage); return { ok: true }; },
    async failRun(day, code) { stages.push(`failed:${code}`); return { ok: true }; },
  };
  const ledger = {
    async lookup() { return { ok: true, state: 'new' }; },
    async recordDiscovered() { ledgerWrites.push('discovered'); return { ok: true }; },
    async recordCandidateWritten() { ledgerWrites.push('candidate_written'); return { ok: true }; },
  };
  const artifactFile = path.join(root, 'fake.dtp.json');
  const dependencies = {
    random_uuid: () => '123e4567-e89b-12d3-a456-426614174000',
    create_lock: async () => ({ ok: true, lock: { token: true } }),
    release_lock: async () => { released += 1; return { ok: true }; },
    create_state_store: () => state,
    create_ledger: () => ledger,
    run_dtp: async () => {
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
  return { dependencies, stages, ledgerWrites, released: () => released, applyCalls: () => applyCalls, ledger, state };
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
    assert.deepEqual(h.ledgerWrites, ['discovered', 'candidate_written']);
    assert.equal(h.released(), 1);
    assert.equal(h.applyCalls(), 0);
    assert.equal(network, 0);
    assert.equal((await fs.readFile(path.join(f.config.candidate_directory, `${DAY}.jsonl`), 'utf8')).includes('今天喝水'), true);
  } finally { globalThis.fetch = originalFetch; }
});

test('existing lock stops before state or source work', async (t) => {
  const f = await fixture(t);
  const h = harness(f.root, { create_lock: async () => ({ ok: false, error_code: 'lock_exists', reason: 'run lock already exists' }) });
  assert.equal((await runDaily(f.config, h.dependencies)).error_code, 'lock_exists');
  assert.deepEqual(h.stages, []);
});

test('processed source produces an empty Candidate artifact without re-adapting semantics', async (t) => {
  const f = await fixture(t);
  const h = harness(f.root);
  h.ledger.lookup = async () => ({ ok: true, state: 'processed', entry: { status: 'candidate_written' } });
  const result = await runDaily(f.config, h.dependencies);
  assert.equal(result.ok, true);
  assert.equal(result.candidate_count, 0);
  assert.equal(await fs.readFile(path.join(f.config.candidate_directory, `${DAY}.jsonl`), 'utf8'), '');
  assert.deepEqual(h.ledgerWrites, []);
});

for (const [name, override, code] of [
  ['adapter', { adapt_export: () => ({ ok: false, error_code: 'invalid_export', reason: 'invalid export' }) }, 'invalid_export'],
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
  assert.deepEqual(parseRunDailyArgs(['run-daily', '--day', DAY, '--source', 'x.jsonl', '--vault', 'vault', '--preview']), { logical_day: DAY, source_file: 'x.jsonl', vault_directory: 'vault' });
  assert.equal(parseRunDailyArgs(['run-daily', '--day', DAY, '--source', 'x.jsonl', '--vault', 'vault']), null);
});
