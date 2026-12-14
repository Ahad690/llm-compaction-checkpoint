import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const installer = join(root, "scripts", "install.mjs")

function run(home, args = []) {
  return execFileSync(process.execPath, [installer, "--home", home, ...args], { encoding: "utf8" })
}

function harnessHome() {
  const home = mkdtempSync(join(tmpdir(), "checkpoint-memory-"))
  mkdirSync(join(home, ".claude"), { recursive: true })
  mkdirSync(join(home, ".codex"), { recursive: true })
  mkdirSync(join(home, ".config", "opencode"), { recursive: true })
  return home
}

function hookGroups(file, event) {
  const doc = JSON.parse(readFileSync(file, "utf8"))
  return (doc.hooks?.[event] ?? []).filter((group) => JSON.stringify(group).includes("checkpoint-memory"))
}

test("installs all three adapters and merges each hook once", () => {
  const home = harnessHome()
  run(home)

  assert.ok(existsSync(join(home, ".claude", "commands", "checkpoint.md")))
  assert.ok(existsSync(join(home, ".codex", "prompts", "checkpoint.md")))
  assert.ok(existsSync(join(home, ".config", "opencode", "plugins", "compaction-memory.ts")))
  assert.ok(existsSync(join(home, ".config", "opencode", "plugins", "lib", "compaction-memory", "snapshot.ts")))
  assert.ok(existsSync(join(home, ".config", "opencode", "prompts", "summary.md")))
  assert.ok(existsSync(join(home, ".checkpoint-memory", "precompact.mjs")))
  assert.ok(existsSync(join(home, ".checkpoint-memory", "claude-checkpoint.mjs")))

  for (const prompt of [
    join(home, ".claude", "commands", "checkpoint.md"),
    join(home, ".codex", "prompts", "checkpoint.md"),
  ]) {
    const text = readFileSync(prompt, "utf8")
    assert.match(text, /checkpoint_<head>_<timestamp>\.md/)
    assert.match(text, /Never overwrite, truncate, rename, or delete an existing versioned checkpoint/)
    assert.match(text, /Every run creates a new versioned file/)
    assert.match(text, /copy the same content byte-for-byte to `checkpoint\.md`/)
  }

  const claudePrecompact = hookGroups(join(home, ".claude", "settings.json"), "PreCompact")
  const claudeStop = hookGroups(join(home, ".claude", "settings.json"), "Stop")
  const claudeSessionStart = hookGroups(join(home, ".claude", "settings.json"), "SessionStart")
  assert.equal(claudePrecompact.length, 1)
  assert.equal(claudeStop.length, 1)
  assert.equal(claudeSessionStart.length, 1)
  assert.equal(claudePrecompact[0].hooks[0].timeout, 900)
  assert.match(claudePrecompact[0].hooks[0].command, /claude-checkpoint\.mjs" precompact/)
  assert.match(claudeStop[0].hooks[0].command, /claude-checkpoint\.mjs" stop/)
  assert.equal(claudeSessionStart[0].matcher, "compact")
  assert.match(claudeSessionStart[0].hooks[0].command, /claude-checkpoint\.mjs" session-start/)
  assert.equal(hookGroups(join(home, ".codex", "hooks.json"), "PreCompact").length, 1)

  const memory = readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8")
  assert.match(memory, /about 85% of the effective auto-compact window/)
  assert.match(memory, /Do not run `\/checkpoint` unless the user explicitly asks/)

  run(home)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "PreCompact").length, 1)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "Stop").length, 1)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "SessionStart").length, 1)
  assert.equal(hookGroups(join(home, ".codex", "hooks.json"), "PreCompact").length, 1)
})

test("uninstall removes its own hooks, commands and markers", () => {
  const home = harnessHome()
  run(home)
  run(home, ["--uninstall"])

  assert.equal(existsSync(join(home, ".claude", "commands", "checkpoint.md")), false)
  assert.equal(existsSync(join(home, ".codex", "prompts", "checkpoint.md")), false)
  assert.equal(existsSync(join(home, ".checkpoint-memory", "claude-checkpoint.mjs")), false)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "PreCompact").length, 0)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "Stop").length, 0)
  assert.equal(hookGroups(join(home, ".claude", "settings.json"), "SessionStart").length, 0)
  assert.equal(hookGroups(join(home, ".codex", "hooks.json"), "PreCompact").length, 0)
  assert.equal(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8").includes("checkpoint-memory:begin"), false)
  assert.equal(readFileSync(join(home, ".codex", "AGENTS.md"), "utf8").includes("checkpoint-memory:begin"), false)
})

test("dry run writes nothing", () => {
  const home = harnessHome()
  run(home, ["--dry-run"])
  assert.equal(existsSync(join(home, ".claude", "commands", "checkpoint.md")), false)
  assert.equal(existsSync(join(home, ".checkpoint-memory")), false)
})
