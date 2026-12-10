# llm-compaction-checkpoint

Cross-harness memory checkpoints for OpenCode, Claude Code, and Codex.

This repository began as `opencode-auto-checkpoint`; the OpenCode two-phase design is preserved in `docs/opencode-design.md`, and the original plugin lives under `payload/opencode/`.

A single PowerShell command installs a detailed `/checkpoint` command into the harnesses you already have, and guards compaction so a session cannot compact without a fresh checkpoint.

The design follows ECC's installer: a PowerShell wrapper delegates to a dependency-free Node runtime; per-harness adapters install files and merge hooks; a shared apply layer backs up files and records what it changed.

## What it installs

| Harness | Files | Hook |
|---|---|---|
| **OpenCode** | `compaction-memory` plugin, libs, `pre-compact.md`, `summary.md` | Automatic `compaction` hook + `/checkpoint` command |
| **Claude Code** | `~/.claude/commands/checkpoint.md` | `PreCompact` guard in `~/.claude/settings.json` |
| **Codex** | `~/.codex/prompts/checkpoint.md` | `PreCompact` guard in `~/.codex/hooks.json` |

Shared state lives in `~/.checkpoint-memory/`:

```text
~/.checkpoint-memory/
├── protocol.md
├── precompact.mjs
├── precompact.log
├── install-state.json
└── checkpoints/
    ├── claude/checkpoint_<head>_<ISO>.md
    └── codex/checkpoint_<head>_<ISO>.md
```

OpenCode keeps immutable checkpoints under `~/.local/state/opencode/memory/<project-id>/<session-id>/checkpoint_<head>_<ISO>.md`.

Every run creates a new file. Earlier checkpoints are never overwritten, truncated, renamed, or deleted. A legacy `checkpoint.md` from an older install is still read, but new checkpoints use the versioned name.

## Install

From the repo:

```powershell
.\install.ps1
```

Options:

```powershell
.\install.ps1 --dry-run
.\install.ps1 --target claude,codex
.\install.ps1 --uninstall
.\install.ps1 --home C:\tmp\test-home --dry-run
```

The installer detects `~/.claude`, `~/.codex`, and `~/.config/opencode` and only touches what it finds. Existing files are backed up as `<file>.bak-checkpoint-<timestamp>`.

## Use

- **Claude Code:** run `/checkpoint`; it writes a new `~/.checkpoint-memory/checkpoints/claude/checkpoint_<head>_<ISO>.md`.
- **Codex:** run `/prompts:checkpoint`; it writes a new `~/.checkpoint-memory/checkpoints/codex/checkpoint_<head>_<ISO>.md`.
- **OpenCode:** run `/checkpoint` or let compaction write the checkpoint automatically.

The file name is `checkpoint_<full HEAD commit>_<ISO timestamp>.md`. The timestamp is ISO 8601 basic UTC, e.g. `20261210T124532.705Z`, so no `:` or `-` in the filename. If the working directory is not a git repository, `<head>` is `nohead`. The command embeds the full 20-section protocol, so the agent writes a detailed working-state file rather than a chat summary. It does not compact.

## Compaction guard

Claude Code and Codex `PreCompact` hooks call `precompact.mjs`. It reads the newest `checkpoint*.md` in `~/.checkpoint-memory/checkpoints/<harness>/`. If no checkpoint exists, or the newest is older than 24 hours, the hook blocks:

- **Claude Code:** exit code 2, with the reason on stderr.
- **Codex:** `{"continue": false, "stopReason": "..."}`.

The reason names the command to run (`/checkpoint` or `/prompts:checkpoint`). That stops compaction before the context is replaced. Write the checkpoint, then compact again. The guard is a safety net, not a generator: it never calls a model and never deletes a checkpoint.

## Why not one shared generator

Each harness has a different model, auth, and transcript format. The command asks the harness's own agent to write the file using its current context, so no API key, provider config, or transcript parser is shared. OpenCode is the exception: its plugin has a native generate API and writes the file itself.

## Verify

```sh
node --test tests/install.test.mjs
```

The test installs into a temporary home, checks the hook merge is idempotent, and verifies uninstall removes its own files without touching unrelated hooks.

## Uninstall

```powershell
.\install.ps1 --uninstall
```

Removes installed files, hook entries containing `checkpoint-memory`, and the marked recovery block. Checkpoints are kept.

## Limits

- Codex custom prompts are deprecated in favor of skills; they still load as `/prompts:<name>` in current releases. If they disappear in a future Codex release, the hook and a skill can replace them.
- The guard checks the newest file in a fixed per-harness directory, not a session-specific one. A checkpoint from a different session can satisfy it for 24 hours; keep the directory current when switching work.
- Checkpoints accumulate. There is no automatic pruning; remove old files yourself if disk use matters.
- Claude Code and Codex hooks must be reviewed/trusted after installation. Codex requires `/hooks` approval; Claude Code may prompt on first run.

## License

MIT
