# AutoDiary

AutoDiary is a local-first pipeline that transforms AI conversation records into daily Markdown journals.

The current release is **V0.1 Alpha**, an initial snapshot of the working pipeline.

It accepts Candidate Event V1 JSONL and writes a chronological daily journal to an Obsidian Vault:

```text
Candidate Event V1 JSONL
          ↓
      AutoDiary
          ↓
Obsidian Daily Markdown
```

## Scope

AutoDiary only generates reliable timeline journal material. It does not perform:

- knowledge classification
- long-term memory management
- AI summarization
- tracker generation
- sleep-cycle or life-day semantic decisions

Candidate claims are preserved as written and ordered by their `captured_at` timestamps.

## Requirements

- Node.js 20 or newer
- A Candidate Event V1 JSONL file
- An existing Obsidian Vault with a `Daily` directory

Users provide their own Candidate directory and Obsidian Vault path. AutoDiary reads the Candidate file supplied on the command line. The current handoff format is Candidate Event V1 JSONL; AutoDiary does not natively integrate with, call, or modify Cyberboss, and Cyberboss integration guidance may be added later. It does not modify the Candidate Event schema.

## Preview

```powershell
node src/index.js autodiary preview --day YYYY-MM-DD --candidates FILE --vault VAULT
```

Preview is always a dry run. It validates and builds the journal but does not create the Markdown file or a backup.

## Apply

```powershell
node src/index.js autodiary apply --day YYYY-MM-DD --candidates FILE --vault VAULT
```

Apply writes `Daily/YYYY-MM-DD.md`. When replacing an existing document, AutoDiary first creates and verifies a sibling backup. The first backup uses `Daily/YYYY-MM-DD.md.autodiary.bak`; later backups use unique names and never overwrite backup history.

## Automatic daily writing

On Windows, AutoDiary can run once per day through Task Scheduler. The default
schedule is 00:00 local time. Each run calculates the previous local calendar
date and looks for:

    <CandidatesDir>\YYYY-MM-DD.jsonl

If that file does not exist, the run succeeds without calling apply, creating a
journal, or creating a backup. If it exists, the existing autodiary apply
pipeline writes Daily/YYYY-MM-DD.md in the selected Vault.

### Windows installation

Run the installer from any directory and supply your own paths:

    & ".\scripts\install-windows-task.ps1" -CandidatesDir "C:\path with spaces\Candidate Events" -Vault "D:\Obsidian\My Vault"

The task is named AutoDiary Daily and runs at 00:00 by default. To customize the
name or time:

    & ".\scripts\install-windows-task.ps1" -CandidatesDir "C:\path\to\candidates" -Vault "D:\path\to\vault" -TaskName "My AutoDiary Task" -RunAt "03:30"

The installer resolves the project directory, PowerShell executable, and
node.exe when the task is created. Private Candidate and Vault paths are stored
only in the local Windows task definition, not in repository files. The task
starts when Windows next has an opportunity if its scheduled time was missed,
and overlapping instances are ignored.

Use -WhatIf to inspect installation without registering a task.

### Manual daily runner

    & ".\scripts\autodiary-daily.ps1" -CandidatesDir "C:\path\to\candidates" -Vault "D:\path\to\vault"

### View or remove the task

    Get-ScheduledTask -TaskName "AutoDiary Daily"
    Unregister-ScheduledTask -TaskName "AutoDiary Daily"

## Output

```markdown
# YYYY-MM-DD

- HH:mm 内容
- HH:mm 内容
```

## Development

```powershell
npm test
npm run check
```
