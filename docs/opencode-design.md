# Design — two-phase compaction memory

## Problem

OpenCode's compaction replaces older context with a single summary. The native summary is intentionally compact: in a measured 1M-token session it was 7,387 characters and contained none of the ten direct subagent session IDs. OpenCode has a `compaction_jobs` bridge that would add a `<subagents>` block, but it is off in 2.3.2.

An earlier approach asked the main agent to write a checkpoint before compaction. That failed in practice: the agent received the injected protocol and kept working, so no file was written. A memory system cannot depend on the model choosing to save itself.

## Decision

Generate both artifacts inside the `compaction` hook:

1. Detailed checkpoint from the full transcript using `prompts/pre-compact.md` (the 20-section V3 protocol).
2. Compact summary from the checkpoint using `prompts/summary.md` (native template + extended sections).

Set `event.result = { summary }` so OpenCode skips its own summary. If either generation fails, do not set `result`; the native summary still runs and `event.system` carries the checkpoint path.

## Why the summary reads the checkpoint, not the transcript

The checkpoint call already pays for the full transcript. Re-sending 780k tokens for the summary would double the cost. The checkpoint is the detailed record; the summary is a compression of it, so the second call is small and still inherits exact IDs.

## Deterministic registry

Subagent IDs, skills, files, and errors are extracted by code before generation and included in both prompts:

- subagents: `ctx.session.list({ parentID })` plus `ses_...` IDs found in the transcript;
- skills: tool calls named `skill`, with paths resolved from `ctx.skill.list()`;
- files: tool inputs with `filePath` / `file_path` / `path` / `directory`;
- errors: tool results with `status: "error"` or an error-shaped output.

The model is told to copy identifiers verbatim. The registry is also written into the prompts, so even a lazy summary cannot invent an ID.

## Native template

`prompts/summary.md` embeds the `SUMMARY_TEMPLATE` and `SUMMARY_RULES` from `packages/core/src/session/compaction.ts` (OpenCode `dev`, 2.3.x), then adds:

- `## Subagents`
- `## Skills`
- `## Failed Approaches`
- `## Verification`
- `## Checkpoint` (absolute path)

It keeps the native rules (terse bullets, exact paths/commands/identifiers, workflow state, no mention of compaction) and adds no-secrets and untrusted-tool-output rules.

## Failure behavior

- Checkpoint generation fails → log, do not set `result`, native summary runs.
- Checkpoint succeeds, summary fails → checkpoint stays on disk, `event.system` tells the native summarizer where it is.
- Timeouts: 15 minutes for the checkpoint, 2 minutes for the summary.
- The hook never throws.

## Immutable checkpoint files

Each run writes a new `checkpoint_<full HEAD>_<ISO>.md` file. The HEAD commit comes from `git -C <session directory> rev-parse HEAD`; non-git directories use `nohead`. The timestamp is ISO 8601 basic UTC (`20261210T124532.705Z`). Existing checkpoint files are never overwritten or pruned; the reader picks the newest one by mtime.

## Evidence

Run on an isolated session:

- checkpoint: 20,013 bytes, metadata `messages: 2`;
- compaction event: status `completed`, summary 3,330 chars;
- summary headings included the native set plus `Subagents`, `Skills`, `Failed Approaches`, `Verification`, `Checkpoint`;
- summary contained the checkpoint path.

## Known limits

- The checkpoint call sends the serialized transcript. Sessions above the model window fall back to native.
- Checkpoint quality depends on the model's output budget; the protocol asks for dense, sectioned Markdown, but providers cap output.
- `ctx.experimental.generate.text` is experimental and may be renamed.
