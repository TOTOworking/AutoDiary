# AutoLog

AutoLog is an independent project for ingesting factual event evidence through a
file protocol. The current slice implements the read-only Candidate Event V1
JSONL reader and the internal DTP Core V1 processing pipeline.

## Current slice

The reader selects a `YYYY-MM-DD.jsonl` file for a requested logical day, parses
every record, validates the closed Candidate Event V1 schema, and fails the whole
read if any physical line is malformed. It reports `source_status` and the SHA-256
of the exact source bytes; missing and zero-byte files are distinct successful
zero-input results.

Candidate Event V1 requires string fields `id`, `captured_at`, `claim`, and
`evidence`. Optional `mode` is one of `planned`, `uncertain`, or `conditional`;
an omitted mode means confirmed. Optional `when` and `context` are strings.
Optional `relation` contains exactly `type` (`supersedes` or `clarifies`) and
string `target_hint`. Extra fields are rejected.

One final line ending is accepted. Empty or whitespace-only physical records,
including blank records in the middle or additional trailing blank records, make
the file invalid.

## Configuration

Set `AUTOLOG_CANDIDATE_DIR` to the external Candidate Event V1 directory. When
unset, the convenience default is:

```text
%USERPROFILE%\.cyberboss\autolog-handoff\candidates\v1
```

This is only a default handoff location. AutoLog does not import, require, call,
or otherwise depend on Cyberboss. **AutoLog does not modify Cyberboss.**

## Usage

```powershell
$env:AUTOLOG_CANDIDATE_DIR = 'C:\path\to\candidate-events'
node src/index.js candidates read 2026-08-25
```

The CLI prints JSON and exits with status 0 for successful reads (including a
missing file), or status 1 for invalid input, invalid files, and command errors.
Ordinary errors do not print stack traces.

## DTP Core V1

The internal processor accepts an injected structured-generation provider for
non-empty input. The provider supplies only a closed DTP Proposal V1 semantic
record list. Program code validates exact-once Candidate coverage, time and
resolution invariants, derives modes and source snapshots from the Reader, and
creates deterministic processing and record IDs. A separate Final DTP validator
rechecks the complete packet against the Reader result. Tests use a fake provider;
there is no production provider or provider network call in this slice.

## Provider layer status

The DTP Provider interface is implemented, and test providers pass through its
closed request/response boundary. The DeepSeek Responses API transport is
implemented and locally tested only with injected fake fetch functions. No real
DeepSeek request has been made; a real-credential smoke test remains pending.

## Module Router Core V1

The Module Router uses a closed, code-defined registry and deterministic rules
to convert validated Final DTP records into Obsidian Writer-compatible Write
Intents. Routing does not use AI, inspect a Vault, access the filesystem, or
write Markdown files. Unknown records fail closed instead of being guessed.
This is a local routing core, not automatic synchronization.

## End-to-end dry run

A local validation path is available from a specified DTP Artifact through the
Artifact Adapter and deterministic Module Router to Obsidian Writer dry-run
results. Dry-run reads only explicitly supplied files and never applies a write.
Real Vault synchronization is not enabled.

Manual preview command:

```powershell
node src/index.js autolog preview ARTIFACT_FILE --vault VAULT_DIR
```

The preview command is always a dry run.

Manual apply uses the same explicit artifact, deterministic Router, Writer markers,
and backup protections:

```powershell
node src/index.js autolog apply ARTIFACT_FILE --vault VAULT_DIR
```

Source Ledger V1 provides append-only, deterministic cross-run source identity,
duplicate and source-mutation detection without storing raw chat content. Scheduler
integration is not implemented.

The Cyberboss Candidate Adapter is a legacy/offline conversion utility for
versioned raw exports. The production Daily Runner consumes an explicitly provided
Candidate Event V1 JSONL file and does not call the adapter or Source Ledger.

Run State Store V1 persists one closed manifest per logical day with checkpointed,
fail-closed stage transitions and verified atomic replacement. Manifests contain no
raw chat or secrets. Scheduler integration is not implemented.

```powershell
npm test
npm run check
```

## Not implemented

This slice has no scheduler, automatic synchronization, production DTP
persistence or canonical manifest, GUI, database, or Cyberboss/ImprintMemory
source dependency. It does not modify, move, delete, or repair Candidate files.
