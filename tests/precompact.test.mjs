import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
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

test("blocks compaction when no checkpoint exists", () => {
  const home = mkdtempSync(join(tmpdir(), "precompact-"))
  copyFileSync(source, join(home, "precompact.mjs"))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).continue, false)
  assert.match(JSON.parse(result.stdout).stopReason, /\/checkpoint/)
})

test("allows compaction for a fresh checkpoint", () => {
  const home = mkdtempSync(join(tmpdir(), "precompact-"))
  copyFileSync(source, join(home, "precompact.mjs"))
  mkdirSync(join(home, "checkpoints", "claude"), { recursive: true })
  writeFileSync(join(home, "checkpoints", "claude", "checkpoint.md"), "x".repeat(2000))
  const result = run(home)
  assert.equal(result.status, 0)
  assert.equal(result.stdout, "")
})
