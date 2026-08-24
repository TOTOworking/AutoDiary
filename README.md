# AutoLog

AutoLog is an independent project for ingesting factual event evidence through a
file protocol. This first slice implements a minimal, read-only Candidate Event
V1 JSONL reader and CLI.

## Current slice

The reader selects a `YYYY-MM-DD.jsonl` file for a requested logical day, parses
every record, validates the closed Candidate Event V1 schema, and fails the whole
read if any physical line is malformed. A missing or empty file is a successful
read containing zero candidates.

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

```powershell
npm test
npm run check
```

## Not implemented

This slice does not modify, move, delete, repair, deduplicate, resolve, classify,
or time-parse Candidates. It has no DTP, scheduler, GUI, database, Obsidian
integration, AI/API calls, or Cyberboss/ImprintMemory source dependency.
