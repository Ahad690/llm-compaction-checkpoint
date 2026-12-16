# llm-compaction-checkpoint

Automatic memory checkpoints for **Claude Code**, **OpenCode**, and **Codex**.

A checkpoint is a detailed Markdown handoff written before context compaction. It preserves the working state, decisions, exact IDs, commits, failures, and next actions so the next agent does not have to rediscover them.

Claude Code and OpenCode generate checkpoints automatically. Codex uses a manual command plus a compaction guard.

- Repository: <https://github.com/Ahad690/llm-compaction-checkpoint>
- Tested with Claude Code `2.1.337` on Windows 11.
- No API key is required. Claude Code uses your existing login/subscription.

## Quick start — Claude Code

Requirements:

- Node.js 20 or newer
- git
- Claude Code CLI, signed in (2.1.x or newer; tested with `2.1.337`)

### Windows (PowerShell)

```powershell
$d = "$env:TEMP\llm-compaction-checkpoint"
git clone --depth 1 https://github.com/Ahad690/llm-compaction-checkpoint.git $d
& "$d\install.ps1" --target claude
```

### macOS / Linux

```bash
d="$(mktemp -d)"
git clone --depth 1 https://github.com/Ahad690/llm-compaction-checkpoint.git "$d"
node "$d/scripts/install.mjs" --target claude
```

The universal installer is `node scripts/install.mjs`; `install.ps1` is the Windows convenience wrapper.

### After installing

1. Restart Claude Code, or open a new session.
2. Run `/hooks`.
3. Approve the `Stop`, `PreCompact`, and `SessionStart` hooks if Claude asks.
4. Confirm all three are listed.

You do **not** need to run `/checkpoint` yourself. At about 85% of the effective auto-compact window the `Stop` hook writes a checkpoint in the background. `PreCompact` checks that the checkpoint covers the latest turn and writes one first if needed.

## What happens automatically

- **At ~85% of the effective auto-compact window:** the `Stop` hook runs after a turn, reads the transcript's last usage, and spawns a detached background checkpoint. For example, 850k of a 1M window, or 340k of a 400k window. The main session keeps running.
- **Before compaction:** the `PreCompact` hook requires a checkpoint that covers the latest assistant turn. If the newest checkpoint is older, it writes a fresh one first. If generation fails, it uses the newest fresh checkpoint as a fallback; if none exists, it blocks and tells you to run `/checkpoint`.
- **Every versioned checkpoint is a new file.** Earlier versioned checkpoints are never overwritten, truncated, renamed, or deleted. `checkpoint.md` is updated to the same content after every run so it always points at the latest snapshot.
- **The model does not self-trigger.** `~/.claude/CLAUDE.md` tells Claude not to run `/checkpoint` on its own. The hooks own the timing.
- **Subagents:** the main checkpoint records every subagent's exact ID, task, status, and result in its Subagent Registry. Subagents are not individually checkpointed; their own transcripts stay under `~/.claude/projects/.../subagents/agent-<id>.jsonl` and can be resumed by ID.
- **Manual snapshot:** `/checkpoint` is still available when you want one immediately.

### Automatic recovery context after compaction

A hook cannot force a specific tool call, but it can put the checkpoint’s recovery manifest directly into the new context:

- **Claude Code:** a `SessionStart` hook with matcher `compact` fires after compaction and injects `hookSpecificOutput.additionalContext` at the start of the new context. The block contains the `checkpoint.md` path and the checkpoint’s **Post-Compaction Recovery Manifest**.
- **OpenCode:** after compaction completes, the plugin writes a session instruction entry keyed `checkpoint-memory` and injects the block into that first post-compaction request. OpenCode renders the entry as a `<context key="checkpoint-memory">` block in the session instructions, so later requests also see it. The entry is not updated during the compaction hook, so the main agent does not read the new checkpoint before compaction.

This is the closest practical equivalent to Claude Code automatically reading `CLAUDE.md`: the key recovery state is already in context, and the full checkpoint file is one `Read` away. The injected block is capped (10,000 chars for Claude, 8,000 for OpenCode), so it carries the recovery manifest rather than re-sending a 50 KB checkpoint on every request.

### Idle compaction

Claude Code can also compact a long session while it is **idle**, before the 85% threshold. The default conditions are a 200k+ token context, about 54 minutes with no request, an awake computer, and the one-hour prompt cache.

To stop that early idle compaction:

```json
"idleCompaction": false
```

in `~/.claude/settings.json`, or turn off **Idle compaction** in `/config` (Claude Code 2.1.302+).

If you keep idle compaction on, `PreCompact` now checks whether the newest checkpoint covers the latest assistant turn. If it does not, it writes a fresh checkpoint before allowing the idle compaction. So a compaction at 82% still gets a checkpoint that covers the 82% state.

## Checkpoint files

Claude Code checkpoints live in:

```text
~/.checkpoint-memory/checkpoints/claude/
```

Each file is named:

```text
checkpoint_<full HEAD commit>_<ISO timestamp>.md
```

Example:

```text
checkpoint_392009124ed964f6ba2b8da2e0762e6b5dd5b8c1_20261210T134048.432Z.md
```

The timestamp is ISO 8601 basic UTC, so there are no `:` or `-` characters in the time. If the session directory is not a git repository, `<head>` is `nohead`.

`checkpoint.md` is the **stable latest snapshot**. It is rewritten atomically after every new versioned checkpoint, so agents can read it first without scanning timestamps or metadata. The versioned `checkpoint_<head>_<ISO>.md` files remain the immutable history. The OpenCode plugin does the same in each session directory, and Codex updates `checkpoint.md` after `/prompts:checkpoint` (with a guard sync as a fallback).

When `checkpoint.md` is replaced, the prior content is preserved:

- If it matches an existing versioned checkpoint, that versioned file remains the permanent record; no duplicate is written.
- If it is a legacy or manually edited snapshot with no versioned copy, it is archived to `history/checkpoint-<timestamp>.md` before replacement.

Shared state:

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
    ├── claude/checkpoint.md
    ├── claude/checkpoint_<head>_<ISO>.md
    ├── codex/checkpoint.md
    └── codex/checkpoint_<head>_<ISO>.md
```

OpenCode keeps the same pair under `~/.local/state/opencode/memory/<project-id>/<session-id>/`.

### Repair existing snapshots

If a `checkpoint.md` is stale from an older install, repair every harness at once:

```sh
node scripts/sync-latest-checkpoint.mjs          # dry run
node scripts/sync-latest-checkpoint.mjs --apply  # write the snapshots
```

The repair copies the newest versioned checkpoint to `checkpoint.md`. If an old snapshot exists, it is preserved in `history/checkpoint-<timestamp>.md` before being replaced.

## How the Claude background checkpoint works

Claude Code's `/btw` is a UI-only side question; it is not available in headless mode. The same fork is available through the CLI:

```text
claude -p --resume <session-id> --fork-session \
  --setting-sources project \
  --allowedTools "" \
  --autocompact 1m
```

That runs a single side turn with the parent session's full context, without touching the main transcript. `claude-checkpoint.mjs` uses it to generate the checkpoint Markdown, then writes the new immutable file itself.

The generator:

- loads the 20-section protocol from `~/.checkpoint-memory/protocol.md`;
- includes the newest previous checkpoint so knowledge is merged forward;
- returns only Markdown, with tools disabled;
- redacts common token patterns before writing;
- falls back to a serialized transcript with `sonnet` if the session cannot be resumed.

## Configuration

Set these before launching Claude Code.

| Variable | Default | Meaning |
|---|---|---|
| `CHECKPOINT_THRESHOLD` | `0.85` | Fraction of the effective window that triggers the `Stop` checkpoint. Use `0.9` for 90%. |
| `CHECKPOINT_PRECOMPACT` | `current` | `current` ensures the checkpoint covers the latest turn before any compaction; `always` writes a new file on every compaction; `never` allows any fresh checkpoint. |
| `CHECKPOINT_MODEL` | session model | Model for the forked resume. Set `sonnet` to reduce cost. |
| `CHECKPOINT_EFFORT` | `high` | Effort level for the checkpoint generation. |
| `CHECKPOINT_TIMEOUT_MS` | `900000` | Maximum time for one generation (15 minutes). |
| `CHECKPOINT_WAIT_MS` | `600000` | How long `PreCompact` waits for a background generation (10 minutes). |

Windows PowerShell:

```powershell
$env:CHECKPOINT_THRESHOLD = "0.9"
$env:CHECKPOINT_MODEL = "sonnet"
$env:CHECKPOINT_PRECOMPACT = "current"
claude
```

macOS / Linux:

```bash
export CHECKPOINT_THRESHOLD=0.9
export CHECKPOINT_MODEL=sonnet
export CHECKPOINT_PRECOMPACT=current
claude
```

The threshold denominator comes from `modelSettings.<model>.autoCompactWindow` in `~/.claude/settings.json`. With a 1M window, 85% is about 850k tokens. If the setting is absent, the script uses 1M for the 5.5 model family and 200k otherwise.

If Claude Code defaults a 1M model to a 400k auto-compact window and you want the full window, set it explicitly:

```json
"modelSettings": {
  "claude-opus-5-5": {
    "autoCompactWindow": 1000000
  }
}
```

Without that, the checkpoint triggers at 85% of 400k, not 85% of 1M.

## Inspect and troubleshoot

Checkpoints:

```powershell
Get-ChildItem "$env:USERPROFILE\.checkpoint-memory\checkpoints\claude" |
  Sort-Object LastWriteTime -Descending
```

```bash
ls -lt ~/.checkpoint-memory/checkpoints/claude | head
```

Log:

```powershell
Get-Content "$env:USERPROFILE\.checkpoint-memory\checkpoints.log" -Tail 30
```

```bash
tail -30 ~/.checkpoint-memory/checkpoints.log
```

Useful log lines:

```text
stop skip ... reason=below threshold (52.1%)
stop spawned ... usage=850000 window=1000000 pct=85.0
checkpoint written ... path=... chars=...
precompact allow ... trigger=auto reason=checkpoint covers latest turn checkpoint=...
precompact allow ... trigger=auto reason=generated for this compaction checkpoint=...
```

State and locks:

- `~/.checkpoint-memory/state/<session-id>.json` — last attempt, status, checkpoint path, usage, and `latestCheckpointPath` when a snapshot was written.
- OpenCode's `metadata.json` — `checkpointPath` points at the immutable versioned file; `latestCheckpointPath` points at `checkpoint.md`.
- `~/.checkpoint-memory/locks/<session-id>.lock` — a generation is in progress. Locks older than 30 minutes are treated as stale.

Common problems:

- **`/hooks` does not show the new hooks:** restart Claude Code and approve them. Some versions hot-reload `settings.json`; others need a restart.
- **`checkpoint.md` is older than the newest versioned file:** run `node scripts/sync-latest-checkpoint.mjs --apply`. This is only needed for snapshots created before the latest-copy write was installed.
- **No checkpoint at 85%:** check `checkpoints.log`. Confirm the Stop hook is trusted, the session is not a subagent, and `CHECKPOINT_THRESHOLD` is what you expect.
- **Compaction says a background checkpoint is still running:** wait a few minutes and compact again. `PreCompact` waits up to 10 minutes by default.
- **Generation failed:** run `/checkpoint` manually, then compact. Check `checkpoints.log` and `state/<session-id>.json` for the error.
- **A stale lock:** delete `~/.checkpoint-memory/locks/<session-id>.lock`; the next attempt can proceed.
- **An older checkpoint is being used:** the newest fresh checkpoint wins. The 85% checkpoint is newer than a manual 45% one and remains until you remove it.

## Other harnesses

| Harness | Behavior |
|---|---|
| **Claude Code** | Automatic `Stop` checkpoint at ~85%, `PreCompact` coverage check before every compaction, and `SessionStart` recovery-context injection after compaction. Manual `/checkpoint` still available. |
| **OpenCode** | Automatic `compaction` hook + `/checkpoint`, plus a `checkpoint-memory` session instruction entry that injects the recovery manifest. Checkpoints live under `~/.local/state/opencode/memory/<project-id>/<session-id>/`. |
| **Codex** | Manual `/prompts:checkpoint`, plus a `PreCompact` guard in `~/.codex/hooks.json`. Codex does not auto-generate. |

Install all detected harnesses (from the cloned repo directory):

```powershell
.\install.ps1
```

Or select them explicitly:

```powershell
.\install.ps1 --target claude,codex,opencode
```

Universal installer options:

```text
node scripts/install.mjs [--dry-run] [--uninstall]
  [--target claude,codex,opencode]
  [--home DIR] [--checkpoint-home DIR]
```

The installer only touches harnesses it detects, or the ones named by `--target`. Existing files are backed up as `<file>.bak-checkpoint-<timestamp>`.

## Uninstall

Windows (from the cloned repo directory):

```powershell
.\install.ps1 --uninstall
```

macOS / Linux:

```bash
node scripts/install.mjs --uninstall
```

This removes the installed hooks, command files, and marked recovery block. **Checkpoints are kept.**

## Verify

```sh
node --test tests/install.test.mjs tests/precompact.test.mjs tests/claude-checkpoint.test.mjs tests/sync-latest.test.mjs
```

The tests cover installation, idempotent hook merging, uninstall, the 85% threshold, checkpoint generation with a fake Claude binary, redaction, PreCompact coverage/allow/block paths, subagent skipping, and stale-snapshot repair.

## Limits and privacy

- The Claude checkpoint uses your Claude Code plan and can take several minutes at high context. It runs in the background.
- The threshold is approximate: it uses the last API response's context usage, not a live token count.
- Checkpoints are local Markdown files. Generating one sends the session context to Anthropic as part of the normal Claude call; no extra service is involved.
- Redaction covers common token shapes, but it is best-effort. Review a checkpoint before sharing it.
- Checkpoints accumulate. There is no automatic pruning; delete old files yourself if disk use matters.
- Subagents are not separately checkpointed. The main checkpoint's Subagent Registry preserves their exact IDs, tasks, statuses, and results; each subagent transcript remains on disk and can be resumed by ID. Per-subagent checkpoints would multiply cost and are not enabled by default.
- The post-compaction injection carries the recovery manifest, not the full checkpoint, and is capped at 10,000 characters for Claude and 8,000 for OpenCode. The full file remains at the injected path and is read for details. Hooks can inject context; they cannot force a specific tool call.
- The guard checks the newest checkpoint in a per-harness directory. Claude checkpoint matching uses the session ID in the snapshot banner; legacy files without a banner can satisfy any session.
- Claude Code hooks must be reviewed/trusted. Codex requires `/hooks` approval. Claude Code may prompt on first run.
- The Node installer and the Claude hook are tested on Windows 11. The same Node path should work on macOS/Linux, but those platforms have not been tested here.
- Codex remains manual: its `PreCompact` guard blocks compaction when no fresh checkpoint exists.

## License

MIT
