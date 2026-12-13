import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const source = join(root, "payload", "precompact.mjs")

function run(home, harness = "claude") {
  return spawnSync(process.execPath, [join(home, "precompact.mjs"), harness], {
    input: JSON.stringify({ session_id: "ses_test", hook_event_name: "PreCompact" }),
    encoding: "utf8",
  })
}

function setup(harness = "claude") {
  const home = mkdtempSync(join(tmpdir(), "precompact-"))
  copyFileSync(source, join(home, "precompact.mjs"))
  mkdirSync(join(home, "checkpoints", harness), { recursive: true })
  return home
}

test("Claude blocks compaction with exit code 2 when no checkpoint exists", () => {
  const home = setup()
  const result = run(home)
  assert.equal(result.status, 2)
  assert.match(result.stderr, /\/checkpoint/)
  assert.match(result.stderr, /checkpoint_<head>_<timestamp>\.md/)
})

test("Codex blocks compaction with the common hook JSON", () => {
  const home = setup("codex")
  const result = run(home, "codex")
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).continue, false)
  assert.match(JSON.parse(result.stdout).stopReason, /\/prompts:checkpoint/)
})

test("allows compaction for a fresh versioned checkpoint", () => {
  const home = setup()
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint_abc1234_20261210T091500.123Z.md"), "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
  assert.equal(result.stderr, "")
})

test("still accepts a fresh legacy checkpoint.md", () => {
  const home = setup()
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint.md"), "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
})

test("updates checkpoint.md to the newest versioned checkpoint", () => {
  const home = setup()
  const snapshot = join(home, "checkpoints", "claude", "checkpoint.md")
  writeFileSync(snapshot, "old")
  const old = new Date(Date.now() - 2 * 60_000)
  utimesSync(snapshot, old, old)
  const newest = join(home, "checkpoints", "claude", "checkpoint_abc1234_20261213T000000.000Z.md")
  writeFileSync(newest, "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(readFileSync(snapshot, "utf8"), "x".repeat(2000))
  const history = readdirSync(join(home, "checkpoints", "claude", "history"))
  assert.ok(history.some((name) => readFileSync(join(home, "checkpoints", "claude", "history", name), "utf8") === "old"))
})

test("blocks when the newest checkpoint is stale", () => {
  const home = setup()
  const old = join(home, "checkpoints", "claude", "checkpoint_abc1234_20261208T000000.000Z.md")
  writeFileSync(old, "x".repeat(2000))
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  utimesSync(old, twoDaysAgo, twoDaysAgo)
  const result = run(home)
  assert.equal(result.status, 2)
  assert.match(result.stderr, /No fresh memory checkpoint/)
})
