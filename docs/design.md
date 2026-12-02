# Automatic Pre-Compaction Checkpoint — Simplified Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fire the supplied `pre-compact.md` automatically as part of a normal agent turn shortly before OpenCode compacts, so the agent writes its own checkpoint file with its own tools; then let OpenCode's native compaction run untouched and let `AGENTS.md` point the agent back to the checkpoint.

**Architecture:** One small plugin with two hooks. `ctx.session.hook("context")` detects that the request is above a configurable share of the model window and, once per cycle, appends the checkpoint protocol plus an absolute output path to `event.system`; the agent executes it in the current turn exactly as if the user had pasted it. `ctx.session.hook("compaction")` only appends a one-line pointer to the checkpoint. No plugin-side summarization, no chunking, no extra generation calls.

**Tech Stack:** OpenCode v2.3.2 (`@opencode/plugin@2.3.2`), TypeScript run by Node v25.9.0, `node --test`.

**Spec:**
- `C:\Users\subha\Downloads\pre-compact-custom-hook-prompt-for-opencode.txt` (protocol, copied verbatim to `prompts/pre-compact.md`)
- `C:\Users\subha\Downloads\pre-compact-custom-hook-prompt-for-opencode-agents.md-amendment.txt` (appended to `AGENTS.md`)

## Global Constraints

- Do not assign `event.result`. Do not call `ctx.session.compact()`. Do not change any `compaction.*` config.
- Do not generate the checkpoint from the plugin. The agent writes it with its own `write` tool; that is the whole point.
- Fire at most once per compaction cycle, with a cooldown; never on every request.
- The hook never throws; a failure logs and returns.
- Do not modify `plugins/ecc-hooks.ts`, `plugins/index.ts`, or provider/MCP config.
- Work happens under `C:\Users\subha\.config\opencode` (not a git repo, so verification replaces commits).

## Why 72%, not 80%

Background summarization starts about 60–70k tokens before the 85% threshold — measured on this machine at ~780k input tokens for the summary request, with the swap at 850k. A trigger at 800k is already too late: the summary snapshot exists and the checkpoint turn is dropped by the 15k keep window. Default `thresholdRatio` is **0.72** (720k), which leaves room for the checkpoint turn to finish before the ~780k snapshot. Background compaction stays **on**; no `compaction.*` config changes.

---

### Task 1: Probe the two hooks

**Files:**
- Create: `C:\Users\subha\AppData\Local\Temp\opencode\precompact-probe\.opencode\plugins\probe.ts`
- Runtime log: `...\precompact-probe\probe.log`

**Interfaces:**
- Produces: `PROBE FINDINGS` recording whether `context` fires per request, whether `event.system.push` is accepted, the shape of `event.messages`, and the model's `limit.context`.

- [ ] **Step 1: Write the probe**

```ts
import { appendFile } from "node:fs/promises"
const log = "C:/Users/subha/AppData/Local/Temp/opencode/precompact-probe/probe.log"
const write = (v: unknown) => appendFile(log, JSON.stringify(v) + "\n")

export default {
  id: "precompact-probe",
  async setup(ctx: any) {
    const models = await ctx.model.list()
    const first = models[0]
    await write({ event: "setup", version: ctx.app?.version, modelKeys: Object.keys(first ?? {}), limit: first?.limit })
    await ctx.session.hook("context", async (event: any) => {
      event.system.push({ type: "text", text: "[probe] ignore this line" })
      await write({
        event: "context", sessionID: event.sessionID, model: event.model,
        messages: event.messages?.length, system: event.system?.length,
        firstMessageKeys: Object.keys(event.messages?.[0] ?? {}),
        textSample: JSON.stringify(event.messages?.[0] ?? {}).slice(0, 300),
      })
    })
    await ctx.session.hook("compaction", async (event: any) => {
      await write({ event: "compaction", sessionID: event.sessionID, messages: event.messages?.length, system: event.system?.length })
    })
  },
}
```

- [ ] **Step 2: Run one turn**

```powershell
cd C:\Users\subha\AppData\Local\Temp\opencode\precompact-probe
opencode run --session ses_precompact_probe_02 --prompt "hello"
```

Expected: exit 0, log has `setup` and at least one `context`.

- [ ] **Step 3: Trigger compaction**

```powershell
opencode api post /api/session/ses_precompact_probe_02/compact --data '{}'
```

Expected: accepted, and the log gains a `compaction` line.

- [ ] **Step 4: Record findings and clean up**

Confirm `context.messages > 0`, `system` accepted the push, and `limit.context` is present. Delete the probe directory and the session:

```powershell
opencode session delete ses_precompact_probe_02
Remove-Item -Recurse -Force .\.opencode
```

---

### Task 2: Threshold and once-per-cycle state

**Files:**
- Create: `plugins/lib/auto-checkpoint/state.ts`
- Test: `plugins/lib/auto-checkpoint/__tests__/state.test.ts`
- Create: `plugins/lib/auto-checkpoint/package.json`

**Interfaces:**
- Produces: `estimateTokens(messages: readonly unknown[]): number` (sums text/JSON length / 4).
- Produces: `shouldFire(input: { tokens: number; limit: number; ratio: number; state: State; now: number; cooldownMs: number }): boolean`.
- Produces: `State = { lastFiredAt?: number; lastCompactionAt?: number; checkpointPath?: string }`.

- [ ] **Step 1: Write the failing tests**

```ts
import test from "node:test"
import assert from "node:assert/strict"
import { estimateTokens, shouldFire } from "../state.ts"

test("fires above the ratio and not below", () => {
  assert.equal(shouldFire({ tokens: 660_000, limit: 1_000_000, ratio: 0.65, state: {}, now: 1_000_000, cooldownMs: 1_800_000 }), true)
  assert.equal(shouldFire({ tokens: 600_000, limit: 1_000_000, ratio: 0.65, state: {}, now: 1_000_000, cooldownMs: 1_800_000 }), false)
})

test("respects cooldown and a recent compaction", () => {
  assert.equal(shouldFire({ tokens: 900_000, limit: 1_000_000, ratio: 0.65, state: { lastFiredAt: 999_000 }, now: 1_000_000, cooldownMs: 1_800_000 }), false)
  assert.equal(shouldFire({ tokens: 900_000, limit: 1_000_000, ratio: 0.65, state: { lastCompactionAt: 990_000 }, now: 1_000_000, cooldownMs: 0 }), false)
})

test("estimateTokens is monotonic in content size", () => {
  assert.ok(estimateTokens([{ content: "x".repeat(4000) }]) >= 1000)
})
```

- [ ] **Step 2: Run to fail**

Run: `node --test plugins/lib/auto-checkpoint/__tests__/state.test.ts`
Expected: FAIL with missing module.

- [ ] **Step 3: Implement**

`shouldFire` returns `tokens >= limit * ratio && now - (state.lastFiredAt ?? 0) >= cooldownMs && now - (state.lastCompactionAt ?? 0) >= 60_000`.
`estimateTokens` recursively sums strings and `JSON.stringify` output, divides by 4, floors.
`package.json`: `{ "type": "module", "private": true }`.

- [ ] **Step 4: Run to pass**

Run: `node --test plugins/lib/auto-checkpoint/__tests__/state.test.ts`
Expected: PASS, 3 tests.

---

### Task 3: The plugin itself

**Files:**
- Create: `plugins/auto-checkpoint.ts`
- Create: `plugins/lib/auto-checkpoint/prompt.ts`
- Test: `plugins/lib/auto-checkpoint/__tests__/prompt.test.ts`

**Interfaces:**
- Produces: `buildInjection(input: { protocol: string; checkpointPath: string; percent: number }): string`.
- Produces: `loadProtocol(configDir: string): Promise<string>` (reads `prompts/pre-compact.md`, throws under 1,000 chars).

- [ ] **Step 1: Write the failing prompt test**

```ts
import test from "node:test"
import assert from "node:assert/strict"
import { buildInjection } from "../prompt.ts"

test("injection names the path, the percentage and includes the protocol verbatim", () => {
  const text = buildInjection({ protocol: "PROTOCOL BODY", checkpointPath: "C:/state/checkpoint.md", percent: 66 })
  assert.match(text, /C:\/state\/checkpoint\.md/)
  assert.match(text, /66%/)
  assert.match(text, /PROTOCOL BODY/)
  assert.match(text, /write tool/i)
  assert.match(text, /CHECKPOINT SAVED/)
})
```

- [ ] **Step 2: Run to fail**

Run: `node --test plugins/lib/auto-checkpoint/__tests__/prompt.test.ts`
Expected: FAIL with missing module.

- [ ] **Step 3: Implement the prompt builder**

```ts
export function buildInjection(input: { protocol: string; checkpointPath: string; percent: number }): string {
  return [
    "## Automatic context checkpoint (before compaction)",
    `The session is at about ${input.percent}% of its context window. Before doing anything else, write your complete memory checkpoint to:`,
    ``,
    `\`${input.checkpointPath}\``,
    ``,
    "Use your write tool. Follow the protocol below exactly. When the file is written, reply `CHECKPOINT SAVED` and continue the current task.",
    "",
    "<pre-compact-protocol>",
    input.protocol,
    "</pre-compact-protocol>",
  ].join("\n")
}
```

- [ ] **Step 4: Implement `plugins/auto-checkpoint.ts`**

```ts
export default {
  id: "auto-checkpoint",
  async setup(ctx: any) {
    const configDir = "C:/Users/subha/.config/opencode"
    const protocol = await loadProtocol(configDir)
    const ratio = Number(ctx.options?.thresholdRatio ?? 0.72)
    const cooldownMs = Number(ctx.options?.cooldownMs ?? 1_800_000)

    await ctx.session.hook("context", async (event: any) => {
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
        const dir = checkpointDir(info?.projectID ?? ctx.location.project.id, event.sessionID)
        const state = await readState(dir)
        const models = await ctx.model.list().catch(() => [])
        const model = models.find((m: any) => m.id === event.model?.id && m.providerID === event.model?.providerID)
        const limit = model?.limit?.context ?? model?.limit?.input ?? 1_000_000
        const tokens = estimateTokens(event.messages)
        if (!shouldFire({ tokens, limit, ratio, state, now: Date.now(), cooldownMs })) return
        const path = `${dir}/checkpoint.md`
        event.system.push({ type: "text", text: buildInjection({ protocol, checkpointPath: path, percent: Math.round((tokens / limit) * 100) }) })
        await writeState(dir, { ...state, lastFiredAt: Date.now(), checkpointPath: path })
      } catch (error) {
        await logFailure(event.sessionID, error)
      }
    })

    await ctx.session.hook("compaction", async (event: any) => {
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
        const dir = checkpointDir(info?.projectID ?? ctx.location.project.id, event.sessionID)
        const state = await readState(dir)
        const saved = await isCheckpointNewerThan(dir, state.lastFiredAt)
        event.system.push({
          type: "text",
          text: `Checkpoint: ${dir}/checkpoint.md (${saved ? "written" : "NOT FOUND — say so in the summary"}). After compaction, read it and follow the recovery protocol in AGENTS.md.`,
        })
        await writeState(dir, { ...state, lastCompactionAt: Date.now() })
      } catch (error) {
        await logFailure(event.sessionID, error)
      }
    })
  },
}
```

Rules this code must obey (assert in review): no `event.result`, no `ctx.session.compact`, no model call, no transcript chunking.

- [ ] **Step 5: Run the test**

Run: `node --test plugins/lib/auto-checkpoint/__tests__/prompt.test.ts`
Expected: PASS.

---

### Task 4: Install the prompt and the recovery protocol

**Files:**
- Create: `prompts/pre-compact.md` (verbatim copy)
- Modify: `AGENTS.md` (append only)

- [ ] **Step 1: Copy**

```powershell
Copy-Item "C:\Users\subha\Downloads\pre-compact-custom-hook-prompt-for-opencode.txt" "C:\Users\subha\.config\opencode\prompts\pre-compact.md"
```

- [ ] **Step 2: Append the amendment and the path**

Append `pre-compact-custom-hook-prompt-for-opencode-agents.md-amendment.txt` verbatim, then:

```md
Checkpoint location: `~/.local/state/opencode/memory/<project-id>/<session-id>/checkpoint.md`.
If it is missing, say so instead of inventing memory. Read `state.json` beside it to see when it was written.
```

---

### Task 5: Prove it end to end

- [ ] **Step 1: Load**

```powershell
opencode plugin list
opencode service restart
```

Expected: `auto-checkpoint` appears; restart exits 0.

- [ ] **Step 2: Force the threshold in a throwaway session**

Temporarily set `thresholdRatio: 0.01` in the plugin options (or edit the constant), run one turn in a scratch directory, and confirm the agent writes the checkpoint and replies `CHECKPOINT SAVED`. Restore `0.65` afterwards.

- [ ] **Step 3: Compact and confirm ordering**

```powershell
opencode api post /api/session/<session-id>/compact --data '{}'
Get-Content "$HOME\.local\state\opencode\memory\<project>\<session>\checkpoint.md" -TotalCount 30
```

Expected: the checkpoint exists and was written before compaction; the native summary still appears; the compaction summary contains the checkpoint path line.

- [ ] **Step 4: Rollback note**

Move `plugins/auto-checkpoint.ts` and `plugins/lib/auto-checkpoint` aside, restart the service, and confirm the plugin is gone. Memory files can stay.

---

## Self-Review

- **Matches the three steps:** prompt fires automatically as part of a turn (Task 3), native compaction untouched (Task 3), `AGENTS.md` recovery (Task 4).
- **No hidden machinery:** no chunking, no map-reduce, no plugin-side generation, no restoration budget.
- **Timing:** 65% default beats the ~60k-early background summary; configurable.
- **Failure:** if the agent does not write the file, the compaction hook says so instead of pretending.
