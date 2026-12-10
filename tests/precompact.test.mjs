import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const source = join(root, "payload", "precompact.mjs")

function run(home) {
  return spawnSync(process.execPath, [join(home, "precompact.mjs"), "claude"], {
    input: JSON.stringify({ session_id: "ses_test", hook_event_name: "PreCompact" }),
    encoding: "utf8",
  })
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "precompact-"))
  copyFileSync(source, join(home, "precompact.mjs"))
  mkdirSync(join(home, "checkpoints", "claude"), { recursive: true })
  return home
}

test("blocks compaction when no checkpoint exists", () => {
  const home = setup()
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).continue, false)
  assert.match(JSON.parse(result.stdout).stopReason, /\/checkpoint/)
  assert.match(JSON.parse(result.stdout).stopReason, /checkpoint_<head>_<timestamp>\.md/)
})

test("allows compaction for a fresh versioned checkpoint", () => {
  const home = setup()
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint_abc1234_2026-12-10T09-15-00-123Z.md"), "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
})

test("still accepts a fresh legacy checkpoint.md", () => {
  const home = setup()
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint.md"), "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
})

test("blocks when the newest checkpoint is stale", () => {
  const home = setup()
  const old = join(home, "checkpoints", "claude", "checkpoint_abc1234_2026-12-08T00-00-00-000Z.md")
  writeFileSync(old, "x".repeat(2000))
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  utimesSync(old, twoDaysAgo, twoDaysAgo)
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).continue, false)
})
