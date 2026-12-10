# llm-compaction-checkpoint

Cross-harness memory checkpoints for OpenCode, Claude Code, and Codex.

This repository began as `opencode-auto-checkpoint`; the OpenCode two-phase design is preserved in `docs/opencode-design.md`, and the original plugin lives under `payload/opencode/`.

A single PowerShell command installs a detailed `/checkpoint` command into the harnesses you already have, and guards compaction so a session cannot compact without a fresh checkpoint.

The design follows ECC's installer: a PowerShell wrapper delegates to a dependency-free Node runtime; per-harness adapters install files and merge hooks; a shared apply layer backs up files and records what it changed.

## What it installs

| Harness | Files | Hook |
|---|---|---|
| **OpenCode** | `compaction-memory` plugin, libs, `pre-compact.md`, `summary.md` | Automatic `compaction` hook + `/checkpoint` command |
| **Claude Code** | `~/.claude/commands/checkpoint.md`, `claude-checkpoint.mjs` | `Stop` trigger at ~85% + `PreCompact` fallback in `~/.claude/settings.json` |
| **Codex** | `~/.codex/prompts/checkpoint.md` | `PreCompact` guard in `~/.codex/hooks.json` |

Shared state lives in `~/.checkpoint-memory/`:

```text
~/.checkpoint-memory/
├── protocol.md
├── precompact.mjs
├── claude-checkpoint.mjs
├── precompact.log
├── checkpoints.log
├── install-state.json
├── state/
├── locks/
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

- **Claude Code:** automatic. The `Stop` hook writes a checkpoint at about 85% context in a background fork. The `PreCompact` hook uses the newest fresh checkpoint; if none exists, it waits for the background generation or writes one synchronously. `/checkpoint` remains available for a manual snapshot, but you should not need it.
- **Codex:** run `/prompts:checkpoint`; it writes a new `~/.checkpoint-memory/checkpoints/codex/checkpoint_<head>_<ISO>.md`.
- **OpenCode:** run `/checkpoint` or let compaction write the checkpoint automatically.

The file name is `checkpoint_<full HEAD commit>_<ISO timestamp>.md`. The timestamp is ISO 8601 basic UTC, e.g. `20261210T124532.705Z`, so no `:` or `-` in the filename. If the working directory is not a git repository, `<head>` is `nohead`. The command embeds the full 20-section protocol, so the agent writes a detailed working-state file rather than a chat summary. It does not compact.

## How Claude automation works

Claude Code's `/btw` is a UI-only side question; headless mode does not expose it. The same fork is available through the CLI:

```text
claude -p --resume <session-id> --fork-session --setting-sources project \
  --allowedTools "" --autocompact 1m
```

That runs a single side turn with the parent session's full context, without touching the main transcript. `claude-checkpoint.mjs` uses it to generate the checkpoint Markdown, then writes the new immutable file itself.

- **`Stop` hook:** after each turn, reads the transcript's last usage. At `CHECKPOINT_THRESHOLD` (default `0.85`) of the model's configured `autoCompactWindow`, it spawns a detached background checkpoint and returns immediately.
- **`PreCompact` hook:** if a fresh checkpoint exists, compaction is allowed immediately. If none exists, it waits for a background generation or runs one synchronously. If generation fails, compaction is blocked with a manual-command hint.
- **No model self-triggering:** `~/.claude/CLAUDE.md` tells the model not to run `/checkpoint` on its own. The hooks own the timing.
- **Tuning:** `CHECKPOINT_THRESHOLD` (e.g. `0.85`), `CHECKPOINT_MODEL` (defaults to the session model for the forked resume), `CHECKPOINT_EFFORT` (default `high`), `CHECKPOINT_TIMEOUT_MS`, and `CHECKPOINT_WAIT_MS`.

## Compaction guard

Claude Code and Codex use `PreCompact` hooks that read the newest `checkpoint*.md` in `~/.checkpoint-memory/checkpoints/<harness>/`.

- **Claude Code:** `claude-checkpoint.mjs precompact` allows compaction with the newest fresh checkpoint for the session. If none exists, it tries to write one; if that fails, it exits 2 with the reason on stderr.
- **Codex:** `precompact.mjs codex` blocks with `{"continue": false, "stopReason": "..."}` when no fresh checkpoint exists. Codex remains manual.

The guard never deletes a checkpoint.

## Why not one shared generator

Each harness has a different model, auth, and transcript format. OpenCode's plugin has a native generate API. Claude Code uses a forked resume of the same session, so the checkpoint sees the real conversation context without re-sending a transcript. Codex still asks its own agent to write the file via `/prompts:checkpoint`.

## Verify

```sh
node --test tests/install.test.mjs tests/precompact.test.mjs tests/claude-checkpoint.test.mjs
```

The tests install into a temporary home, check hook merging is idempotent, verify uninstall, exercise the 85% threshold, generate a checkpoint with a fake Claude binary, and check the PreCompact allow/block/fallback paths.

## Uninstall

```powershell
.\install.ps1 --uninstall
```

Removes installed files, hook entries containing `checkpoint-memory`, and the marked recovery block. Checkpoints are kept.

## Limits

- Codex custom prompts are deprecated in favor of skills; they still load as `/prompts:<name>` in current releases. If they disappear in a future Codex release, the hook and a skill can replace them.
- The guard checks the newest file in a fixed per-harness directory, not a session-specific one. A checkpoint from a different session can satisfy it for 24 hours; keep the directory current when switching work.
- Checkpoints accumulate. There is no automatic pruning; remove old files yourself if disk use matters.
- Claude's automatic checkpoint uses the same Claude plan and can take several minutes at high context. It runs in the background at 85%; the `PreCompact` fallback waits for it or writes one synchronously.
- Claude Code must load the new hooks. Current releases often hot-reload `settings.json`; if `/hooks` does not show the `Stop` hook, restart Claude Code and resume the session.
- Claude Code and Codex hooks must be reviewed/trusted after installation. Codex requires `/hooks` approval; Claude Code may prompt on first run.

## License

MIT
