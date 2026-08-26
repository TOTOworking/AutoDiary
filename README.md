# AutoDiary

AutoDiary is a local-first pipeline that transforms AI conversation records into daily Markdown journals.

It reads Cyberboss Candidate Event V1 JSONL and writes a chronological daily journal to an Obsidian Vault:

```text
Cyberboss Candidate Event V1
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

Candidate claims are preserved as written and ordered by their `captured_at` timestamps.

## Requirements

- Node.js 20 or newer
- A Candidate Event V1 JSONL file
- An existing Obsidian Vault with a `Daily` directory

AutoDiary reads the Candidate file supplied on the command line. It does not call or modify Cyberboss and does not modify the Candidate Event schema.

## Preview

```powershell
node src/index.js autodiary preview --day YYYY-MM-DD --candidates FILE --vault VAULT
```

Preview is always a dry run. It validates and builds the journal but does not create the Markdown file or a backup.

## Apply

```powershell
node src/index.js autodiary apply --day YYYY-MM-DD --candidates FILE --vault VAULT
```

Apply writes `Daily/YYYY-MM-DD.md`. When replacing an existing document, AutoDiary first creates and verifies `Daily/YYYY-MM-DD.md.autodiary.bak`. An existing backup blocks replacement.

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
