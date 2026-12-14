import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { contextWindow, decideStop, generateCheckpoint, readTranscript } from "../payload/claude-checkpoint.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const script = join(root, "payload", "claude-checkpoint.mjs")

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "claude-checkpoint-"))
  mkdirSync(join(home, "checkpoints", "claude"), { recursive: true })
  mkdirSync(join(home, "state"), { recursive: true })
  mkdirSync(join(home, "locks"), { recursive: true })
  writeFileSync(join(home, "protocol.md"), "# Protocol\n\nWrite a complete checkpoint.\n")
  return home
}

function makeTranscript(home, usage, lastAssistantAt = new Date().toISOString()) {
  const path = join(home, "session.jsonl")
  const lines = [
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-10T13:00:00.000Z",
      sessionId: "ses_test",
      message: { role: "user", content: [{ type: "text", text: "hello" }] },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: lastAssistantAt,
      sessionId: "ses_test",
      message: {
        role: "assistant",
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 0,
          cache_read_input_tokens: usage,
          cache_creation_input_tokens: 0,
          output_tokens: 10,
        },
        content: [{ type: "text", text: "hi" }],
      },
    }),
  ]
  writeFileSync(path, `${lines.join("\n")}\n`)
  return path
}

function makeSettings(home, window = 1_000_000) {
  const path = join(home, "claude-settings.json")
  writeFileSync(
    path,
    JSON.stringify({ modelSettings: { "claude-opus-5-5": { autoCompactWindow: window } } }),
  )
  return path
}

function makeSubagentTranscript(home, usage = 850_000) {
  const dir = join(home, "subagents")
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "agent-test.jsonl")
  const lines = [
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-10T13:00:00.000Z",
      sessionId: "ses_main",
      agentId: "agent-test",
      isSidechain: true,
      message: { role: "user", content: [{ type: "text", text: "subagent task" }] },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: new Date().toISOString(),
      sessionId: "ses_main",
      agentId: "agent-test",
      isSidechain: true,
      message: {
        role: "assistant",
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 0,
          cache_read_input_tokens: usage,
          cache_creation_input_tokens: 0,
          output_tokens: 10,
        },
        content: [{ type: "text", text: "done" }],
      },
    }),
  ]
  writeFileSync(path, `${lines.join("\n")}\n`)
  return path
}

function makeFakeClaude(home) {
  const path = join(home, "fake-claude.mjs")
  writeFileSync(
    path,
    [
      'import { writeFileSync } from "node:fs"',
      "const chunks = []",
      "for await (const chunk of process.stdin) chunks.push(chunk)",
      'if (process.env.FAKE_CLAUDE_ARGS) writeFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify(process.argv.slice(2)))',
      'if (process.env.FAKE_CLAUDE_FAIL === "1") { process.stderr.write("fake failure"); process.exit(1) }',
      'process.stdout.write("# Fake checkpoint\\n\\n## Objective\\n- test sk-abcdefghijklmnopqrstuvwx\\n\\n" + "x".repeat(2000) + "\\n")',
    ].join("\n"),
  )
  return path
}

function cli(home, args, input, extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, CHECKPOINT_HOME: home, ...extraEnv },
  })
}

test("reads the latest assistant usage and model from a transcript", () => {
  const home = makeHome()
  const transcript = makeTranscript(home, 850_000)
  const result = readTranscript(transcript)
  assert.equal(result.usage, 850_000)
  assert.equal(result.model, "claude-opus-5-5")
  assert.equal(result.sidechain, false)
  assert.match(result.lastAssistantAt, /^\d{4}-/)
})

test("uses the configured auto-compact window", () => {
  const home = makeHome()
  const settings = makeSettings(home, 1_000_000)
  process.env.CHECKPOINT_CLAUDE_SETTINGS = settings
  assert.equal(contextWindow("claude-opus-5-5"), 1_000_000)
  delete process.env.CHECKPOINT_CLAUDE_SETTINGS
})

test("Stop triggers only at the threshold", () => {
  const home = makeHome()
  const settings = makeSettings(home)
  process.env.CHECKPOINT_HOME = home
  process.env.CHECKPOINT_CLAUDE_SETTINGS = settings
  process.env.CHECKPOINT_THRESHOLD = "0.85"

  const below = decideStop({
    sessionID: "ses_below",
    transcriptPath: makeTranscript(home, 849_000),
    cwd: home,
  })
  assert.equal(below.action, "skip")

  const at = decideStop({
    sessionID: "ses_at",
    transcriptPath: makeTranscript(home, 850_000),
    cwd: home,
  })
  assert.equal(at.action, "spawn")

  const active = decideStop({
    sessionID: "ses_at",
    transcriptPath: makeTranscript(home, 850_000),
    cwd: home,
    stopHookActive: true,
  })
  assert.equal(active.action, "skip")

  delete process.env.CHECKPOINT_HOME
  delete process.env.CHECKPOINT_CLAUDE_SETTINGS
  delete process.env.CHECKPOINT_THRESHOLD
})

test("Stop skips subagent transcripts", () => {
  const home = makeHome()
  const decision = decideStop({
    sessionID: "ses_main",
    transcriptPath: join(home, "subagents", "agent-test.jsonl"),
    cwd: home,
  })
  assert.equal(decision.action, "skip")
  assert.match(decision.reason, /subagent/)
})

test("precompact skips subagent transcripts", () => {
  const home = makeHome()
  const transcript = makeSubagentTranscript(home)
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({
    session_id: "ses_main",
    transcript_path: transcript,
    cwd: home,
    trigger: "auto",
  }), {
    CHECKPOINT_CLAUDE_BIN: fake,
  })
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
  assert.match(readFileSync(join(home, "checkpoints.log"), "utf8"), /reason=subagent transcript/)
  assert.equal(readdirSync(join(home, "checkpoints", "claude")).length, 0)
})

test("generates a checkpoint in a background-style fork and redacts secrets", async () => {
  const home = makeHome()
  const transcript = makeTranscript(home, 850_000)
  const fake = makeFakeClaude(home)
  const argsFile = join(home, "args.json")
  const previousHome = process.env.CHECKPOINT_HOME
  const previousBin = process.env.CHECKPOINT_CLAUDE_BIN
  const previousArgs = process.env.FAKE_CLAUDE_ARGS
  process.env.CHECKPOINT_HOME = home
  process.env.CHECKPOINT_CLAUDE_BIN = fake
  process.env.FAKE_CLAUDE_ARGS = argsFile

  const result = await generateCheckpoint({
    sessionID: "ses_test",
    transcriptPath: transcript,
    cwd: home,
  })

  assert.ok(existsSync(result.path))
  const text = readFileSync(result.path, "utf8")
  assert.match(text, /checkpoint-memory:snapshot/)
  assert.match(text, /# Fake checkpoint/)
  assert.match(text, /\[REDACTED:openai\]/)
  assert.ok(text.length > 1024)

  const latest = join(home, "checkpoints", "claude", "checkpoint.md")
  assert.ok(existsSync(latest))
  assert.equal(readFileSync(latest, "utf8"), text)

  const args = JSON.parse(readFileSync(argsFile, "utf8"))
  assert.ok(args.includes("--resume"))
  assert.ok(args.includes("ses_test"))
  assert.ok(args.includes("--fork-session"))
  assert.ok(args.includes("--setting-sources"))
  assert.ok(args.includes("project"))
  assert.ok(args.includes("--allowedTools"))

  const state = JSON.parse(readFileSync(join(home, "state", "ses_test.json"), "utf8"))
  assert.equal(state.status, "done")
  assert.equal(state.lastCheckpointPath, result.path)

  process.env.CHECKPOINT_HOME = previousHome
  process.env.CHECKPOINT_CLAUDE_BIN = previousBin
  process.env.FAKE_CLAUDE_ARGS = previousArgs
})

test("archives a legacy checkpoint.md before replacing it", async () => {
  const home = makeHome()
  const legacy = `# legacy checkpoint\n\n${"x".repeat(2000)}`
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint.md"), legacy)
  const transcript = makeTranscript(home, 850_000)
  const fake = makeFakeClaude(home)
  const previousHome = process.env.CHECKPOINT_HOME
  const previousBin = process.env.CHECKPOINT_CLAUDE_BIN
  process.env.CHECKPOINT_HOME = home
  process.env.CHECKPOINT_CLAUDE_BIN = fake
  try {
    await generateCheckpoint({ sessionID: "ses_legacy", transcriptPath: transcript, cwd: home })
    const history = readdirSync(join(home, "checkpoints", "claude", "history"))
    assert.ok(history.some((name) => readFileSync(join(home, "checkpoints", "claude", "history", name), "utf8") === legacy))
  } finally {
    process.env.CHECKPOINT_HOME = previousHome
    process.env.CHECKPOINT_CLAUDE_BIN = previousBin
  }
})

test("SessionStart injects the newest checkpoint recovery manifest", () => {
  const home = makeHome()
  const checkpoint = join(home, "checkpoints", "claude", "checkpoint_abc_20261214T000000.000Z.md")
  writeFileSync(
    checkpoint,
    [
      "<!-- checkpoint-memory:snapshot -->",
      "> **Snapshot, not live state.** Generated 2026-12-14T00:00:00.000Z from session ses_test.",
      "",
      "# Checkpoint",
      "",
      "## 19. Post-Compaction Recovery Manifest",
      "1. Read the ledger.",
      "2. Resume subagent a123.",
      "",
      "## 20. Final Checkpoint Audit",
      "- done",
      "x".repeat(2000),
    ].join("\n"),
  )
  const result = cli(home, ["session-start"], JSON.stringify({
    session_id: "ses_test",
    source: "compact",
  }))
  assert.equal(result.status, 0)
  const output = JSON.parse(result.stdout)
  assert.equal(output.hookSpecificOutput.hookEventName, "SessionStart")
  assert.match(output.hookSpecificOutput.additionalContext, /checkpoint_abc_20261214T000000\.000Z\.md/)
  assert.match(output.hookSpecificOutput.additionalContext, /Read the ledger/)
  assert.doesNotMatch(output.hookSpecificOutput.additionalContext, /Final Checkpoint Audit/)
})

test("SessionStart reports when no checkpoint exists", () => {
  const home = makeHome()
  const result = cli(home, ["session-start"], JSON.stringify({
    session_id: "ses_none",
    source: "compact",
  }))
  assert.equal(result.status, 0)
  const output = JSON.parse(result.stdout)
  assert.match(output.hookSpecificOutput.additionalContext, /No memory checkpoint exists/)
})

test("precompact allows a fresh checkpoint that covers the last assistant turn", () => {
  const home = makeHome()
  const checkpoint = join(home, "checkpoints", "claude", "checkpoint_abc_20261210T130000.000Z.md")
  writeFileSync(checkpoint, "x".repeat(2000))
  const transcript = makeTranscript(home, 500_000, new Date(Date.now() - 60_000).toISOString())
  const result = cli(home, ["precompact"], JSON.stringify({ session_id: "ses_fresh", transcript_path: transcript, cwd: home }))
  assert.equal(result.status, 0)
  assert.match(result.stdout, /A detailed memory checkpoint is available at/)
  assert.match(result.stdout, /checkpoint_abc_20261210T130000\.000Z\.md/)
})

test("precompact generates when no checkpoint exists", () => {
  const home = makeHome()
  const transcript = makeTranscript(home, 850_000)
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({ session_id: "ses_gen", transcript_path: transcript, cwd: home }), {
    CHECKPOINT_CLAUDE_BIN: fake,
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /A detailed memory checkpoint is available at/)
  const files = readdirSync(join(home, "checkpoints", "claude"))
  assert.ok(files.some((name) => /^checkpoint_nohead_/.test(name)))
})

test("precompact blocks when generation fails and no checkpoint exists", () => {
  const home = makeHome()
  const transcript = makeTranscript(home, 850_000)
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({ session_id: "ses_fail", transcript_path: transcript, cwd: home }), {
    CHECKPOINT_CLAUDE_BIN: fake,
    FAKE_CLAUDE_FAIL: "1",
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /automatic generation failed/)
})

test("idle compaction gets a fresh checkpoint when the existing one is older than the latest turn", () => {
  const home = makeHome()
  const oldCheckpoint = join(home, "checkpoints", "claude", "checkpoint_old_20261210T130000.000Z.md")
  writeFileSync(oldCheckpoint, "x".repeat(2000))
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(oldCheckpoint, old, old)
  const transcript = makeTranscript(home, 820_000, new Date().toISOString())
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({
    session_id: "ses_idle",
    transcript_path: transcript,
    cwd: home,
    trigger: "auto",
  }), {
    CHECKPOINT_CLAUDE_BIN: fake,
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /A detailed memory checkpoint is available at/)
  const files = readdirSync(join(home, "checkpoints", "claude"))
  const versioned = files.filter((name) => /^checkpoint_.*\.md$/.test(name))
  assert.equal(versioned.length, 2)
  assert.ok(files.includes("checkpoint.md"))
})

test("CHECKPOINT_PRECOMPACT=never allows an older fresh checkpoint without regenerating", () => {
  const home = makeHome()
  const checkpoint = join(home, "checkpoints", "claude", "checkpoint_old_20261210T130000.000Z.md")
  writeFileSync(checkpoint, "x".repeat(2000))
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(checkpoint, old, old)
  const transcript = makeTranscript(home, 820_000, new Date().toISOString())
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({
    session_id: "ses_never",
    transcript_path: transcript,
    cwd: home,
    trigger: "auto",
  }), {
    CHECKPOINT_CLAUDE_BIN: fake,
    CHECKPOINT_PRECOMPACT: "never",
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /checkpoint_old_20261210T130000\.000Z\.md/)
  assert.equal(readdirSync(join(home, "checkpoints", "claude")).length, 1)
})

test("precompact falls back to an older fresh checkpoint when generation fails", () => {
  const home = makeHome()
  const checkpoint = join(home, "checkpoints", "claude", "checkpoint_old_20261210T130000.000Z.md")
  writeFileSync(checkpoint, "x".repeat(2000))
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(checkpoint, old, old)
  const transcript = makeTranscript(home, 850_000, new Date().toISOString())
  const fake = makeFakeClaude(home)
  const result = cli(home, ["precompact"], JSON.stringify({ session_id: "ses_fallback", transcript_path: transcript, cwd: home }), {
    CHECKPOINT_CLAUDE_BIN: fake,
    FAKE_CLAUDE_FAIL: "1",
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /checkpoint_old_20261210T130000\.000Z\.md/)
  assert.match(readFileSync(join(home, "checkpoints.log"), "utf8"), /generation failed, using fallback/)
})

test("Stop logs a would-spawn decision without spawning when disabled", () => {
  const home = makeHome()
  const settings = makeSettings(home)
  const transcript = makeTranscript(home, 850_000)
  const result = cli(home, ["stop"], JSON.stringify({
    session_id: "ses_stop",
    transcript_path: transcript,
    cwd: home,
    hook_event_name: "Stop",
    stop_hook_active: false,
  }), {
    CHECKPOINT_CLAUDE_SETTINGS: settings,
    CHECKPOINT_NO_SPAWN: "1",
  })
  assert.equal(result.status, 0)
  assert.match(readFileSync(join(home, "checkpoints.log"), "utf8"), /would-spawn/)
})

test("Stop skips below the threshold", () => {
  const home = makeHome()
  const settings = makeSettings(home)
  const transcript = makeTranscript(home, 100_000)
  const result = cli(home, ["stop"], JSON.stringify({
    session_id: "ses_low",
    transcript_path: transcript,
    cwd: home,
    hook_event_name: "Stop",
    stop_hook_active: false,
  }), {
    CHECKPOINT_CLAUDE_SETTINGS: settings,
    CHECKPOINT_NO_SPAWN: "1",
  })
  assert.equal(result.status, 0)
  assert.match(readFileSync(join(home, "checkpoints.log"), "utf8"), /below threshold/)
})
