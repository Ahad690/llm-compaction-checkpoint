import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const script = join(root, "scripts", "sync-latest-checkpoint.mjs")

test("repairs a stale checkpoint.md and preserves the old snapshot", () => {
  const home = mkdtempSync(join(tmpdir(), "sync-latest-"))
  const dir = join(home, ".checkpoint-memory", "checkpoints", "claude")
  mkdirSync(dir, { recursive: true })

  const oldText = "old".repeat(600)
  const newText = "new".repeat(600)
  const snapshot = join(dir, "checkpoint.md")
  const versioned = join(dir, "checkpoint_abc1234_20261213T000000.000Z.md")
  writeFileSync(snapshot, oldText)
  writeFileSync(versioned, newText)
  const oldTime = new Date(Date.now() - 10 * 60_000)
  utimesSync(snapshot, oldTime, oldTime)

  const result = spawnSync(process.execPath, [script, "--apply"], {
    encoding: "utf8",
    env: {
      ...process.env,
      CHECKPOINT_SYNC_HOME: home,
      XDG_STATE_HOME: join(home, "state"),
    },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(snapshot, "utf8"), newText)

  const history = readdirSync(join(dir, "history"))
  assert.ok(history.length >= 1)
  assert.ok(history.some((name) => readFileSync(join(dir, "history", name), "utf8") === oldText))
})

test("dry run reports but does not write", () => {
  const home = mkdtempSync(join(tmpdir(), "sync-latest-"))
  const dir = join(home, ".checkpoint-memory", "checkpoints", "claude")
  mkdirSync(dir, { recursive: true })
  const snapshot = join(dir, "checkpoint.md")
  const versioned = join(dir, "checkpoint_abc1234_20261213T000000.000Z.md")
  writeFileSync(snapshot, "old".repeat(600))
  writeFileSync(versioned, "new".repeat(600))
  const oldTime = new Date(Date.now() - 10 * 60_000)
  utimesSync(snapshot, oldTime, oldTime)

  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      CHECKPOINT_SYNC_HOME: home,
      XDG_STATE_HOME: join(home, "state"),
    },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /would sync/)
  assert.equal(readFileSync(snapshot, "utf8"), "old".repeat(600))
})
