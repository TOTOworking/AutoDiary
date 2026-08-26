'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const DAILY_SCRIPT = path.join(ROOT, 'scripts', 'autodiary-daily.ps1');
const INSTALL_SCRIPT = path.join(ROOT, 'scripts', 'install-windows-task.ps1');
const POWERSHELL = 'pwsh.exe';
const DAY = '2026-08-25';

test('installer defaults to midnight while retaining RunAt customization', async () => {
  const source = await fs.readFile(INSTALL_SCRIPT, 'utf8');
  assert.match(source, /\[string\] \$RunAt = '00:00'/);
  assert.match(source, /\[ValidatePattern\('\^\(\?:\[01\]\\d\|2\[0-3\]\):\[0-5\]\\d\$'\)\]/);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodiary scheduler spaces '));
  const candidates = path.join(root, 'Candidate Events');
  const vault = path.join(root, 'Obsidian Vault');
  await fs.mkdir(candidates);
  await fs.mkdir(path.join(vault, 'Daily'), { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { candidates, root, vault };
}

function runScript(script, args) {
  return spawnSync(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { cwd: ROOT, encoding: 'utf8' },
  );
}

function schedulerArgs({ candidates, vault }) {
  return [
    '-CandidatesDir',
    candidates,
    '-Vault',
    vault,
    '-Now',
    '2026-08-26T12:00:00',
  ];
}

test('daily runner computes the previous local calendar day and safely skips missing input', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const paths = await fixture(t);
  const result = runScript(DAILY_SCRIPT, schedulerArgs(paths));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    ok: true,
    status: 'skipped',
    reason: 'candidate_not_found',
    logical_day: DAY,
  });
  await assert.rejects(fs.access(path.join(paths.vault, 'Daily', DAY + '.md')));
  await assert.rejects(fs.access(path.join(paths.vault, 'Daily', DAY + '.md.autodiary.bak')));
});

test('daily runner passes paths containing spaces to the existing apply pipeline', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const paths = await fixture(t);
  const candidateFile = path.join(paths.candidates, DAY + '.jsonl');
  const candidate = {
    id: 'ce_123e4567-e89b-12d3-a456-426614174000',
    captured_at: '2026-08-25T09:05:00+08:00',
    claim: '今天喝了两升多的水。',
    evidence: 'conversation evidence',
  };
  await fs.writeFile(candidateFile, JSON.stringify(candidate) + '\n', 'utf8');

  const result = runScript(DAILY_SCRIPT, schedulerArgs(paths));

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.command, 'apply');
  assert.equal(output.dry_run, false);
  assert.equal(output.logical_day, DAY);
  assert.equal(
    await fs.readFile(path.join(paths.vault, 'Daily', DAY + '.md'), 'utf8'),
    '# 2026-08-25\n\n- 09:05 今天喝了两升多的水。\n',
  );
});

test('PowerShell scripts parse without syntax errors', {
  skip: process.platform !== 'win32',
}, () => {
  for (const script of [DAILY_SCRIPT, INSTALL_SCRIPT]) {
    const command = [
      '$tokens = $null',
      '$errors = $null',
      '[System.Management.Automation.Language.Parser]::ParseFile($env:AUTODIARY_SCRIPT, [ref]$tokens, [ref]$errors) | Out-Null',
      'if ($errors.Count -ne 0) {',
      '  $errors | ForEach-Object { [Console]::Error.WriteLine($_.Message) }',
      '  exit 1',
      '}',
    ].join('; ');
    const result = spawnSync(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', command],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, AUTODIARY_SCRIPT: script },
      },
    );
    assert.equal(result.status, 0, result.stderr);
  }
});

test('installer WhatIf validates configuration without leaving a scheduled task', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const paths = await fixture(t);
  const taskName = 'AutoDiary Test ' + process.pid + ' ' + Date.now();
  const result = runScript(INSTALL_SCRIPT, [
    '-CandidatesDir',
    paths.candidates,
    '-Vault',
    paths.vault,
    '-TaskName',
    taskName,
    '-RunAt',
    '03:15',
    '-WhatIf',
  ]);
  assert.equal(result.status, 0, result.stderr);

  const query = spawnSync(
    POWERSHELL,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'if (Get-ScheduledTask -TaskName $env:AUTODIARY_TASK -ErrorAction SilentlyContinue) { exit 1 }',
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, AUTODIARY_TASK: taskName },
    },
  );
  assert.equal(query.status, 0, query.stderr);
});
