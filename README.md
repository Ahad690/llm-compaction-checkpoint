# opencode-auto-checkpoint

Fires a full memory-checkpoint turn automatically before OpenCode's background compaction, so the agent writes a durable Markdown checkpoint while it still has the context — then lets OpenCode compact natively.

The problem this solves: OpenCode's native summary is lossy, and when the conversation is too long to compact it sends a *shortened* transcript and may leave out the oldest exchanges. This plugin uses your own checkpoint protocol to write the full record to disk first.

## Why 72%

Measured on a 1M-token OpenCode 2.3.2 session from `opencode.db`:

| Observation | Value |
|---|---|
| Background summary request | ~741k–788k input tokens |
| Held summary swapped in | 850k (85%, default `buffer: "15%"`) |
| Request after compaction | 44k–84k tokens |

A trigger at 80% is too late: the summary snapshot already exists at ~780k, and the checkpoint turn is discarded by the ~15k recent-context window. 72% (720k) leaves room for the checkpoint turn to finish before the snapshot.

## How it works

- `ctx.session.hook("context")` — when the outgoing request is at or above 72% of the model window, once per 30 minutes, append `prompts/pre-compact.md` plus the absolute checkpoint path to `event.system`. The agent writes the file with its own `write` tool, exactly as if the protocol had been pasted.
- If the checkpoint is still missing on the next continuations, append a short reminder (max 3), never the full 17.5 KB protocol.
- `ctx.session.hook("compaction")` — append one pointer line with the checkpoint path; never assign `event.result`, never call `session.compact()`, never change `compaction.*` config.
- After compaction, one short pointer on the next request tells the agent to read the checkpoint.

No plugin-side model calls, no chunking, no map-reduce, no restoration manifest.

## Install

Copy these into `~/.config/opencode/`:

```
plugins/auto-checkpoint.ts
plugins/lib/auto-checkpoint/*
prompts/pre-compact.md
```

Append `AGENTS.amendment.md` to your global `AGENTS.md`, then restart OpenCode (or `opencode service restart`).

## Configuration

None required. Background compaction stays enabled.

- `AUTO_CHECKPOINT_RATIO` (env) or plugin option `thresholdRatio`: default `0.72`.
- Plugin option `cooldownMs`: default `1800000` (30 min).

## Storage

```
~/.local/state/opencode/memory/<project-id>/<session-id>/
├── checkpoint.md
├── state.json
└── errors.log
```

`state.json` holds only timestamps and the checkpoint path — no transcript, no credentials. `errors.log` is capped at 256 KB and redacts common token prefixes.

## Tests

```sh
node --test plugins/lib/auto-checkpoint/__tests__/state.test.ts \
          plugins/lib/auto-checkpoint/__tests__/prompt.test.ts \
          plugins/lib/auto-checkpoint/__tests__/store.test.ts
```

17 tests: threshold and cooldown logic, invalid env values, wrapped `ctx.model.list()` response, `context/input` limit bounds, base64 image inflation, path traversal, corrupt state recovery, atomic state writes, and minimum checkpoint size.

## Verified

- Forced-threshold run in a throwaway session: the hook injected the protocol, the agent wrote a 15,828-byte `checkpoint.md`, no `errors.log`, replied `CHECKPOINT SAVED`.
- Manual compaction on that session: native summary produced (3,153 chars), status `completed`, and it contains the checkpoint pointer.
- `event.result` is never set, so OpenCode's own summarizer still runs.

## Caveats

- If the model's context limit cannot be resolved from `ctx.model.list()`, the hook skips rather than guessing; a wrong guess would fire far too early or never.
- The checkpoint is written by the agent, so a model that ignores the instruction produces no checkpoint; the compaction hook then says "not found" instead of pretending.
- OpenCode 2.x only (`ctx.session.hook("context")` / `"compaction"`).

## License

MIT
