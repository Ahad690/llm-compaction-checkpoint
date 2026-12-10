#!/usr/bin/env node
import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { copyFile, readText, writeText } from "./lib/fs.mjs"
import * as claude from "./targets/claude.mjs"
import * as codex from "./targets/codex.mjs"
import * as opencode from "./targets/opencode.mjs"

const TARGETS = [claude, codex, opencode]
const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, "..")
const payload = join(repoRoot, "payload")

function parseArgs(argv) {
  const options = {
    dryRun: false,
    uninstall: false,
    home: homedir(),
    checkpointHome: undefined,
    targets: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--dry-run") options.dryRun = true
    else if (arg === "--uninstall") options.uninstall = true
    else if (arg === "--home") options.home = argv[++i]
    else if (arg === "--checkpoint-home") options.checkpointHome = argv[++i]
    else if (arg === "--target") options.targets.push(...String(argv[++i] ?? "").split(",").filter(Boolean))
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: install.ps1 [--dry-run] [--uninstall] [--target claude,codex,opencode] [--home DIR] [--checkpoint-home DIR]")
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  options.checkpointHome ??= join(options.home, ".checkpoint-memory")
  return options
}

function selectTargets(options) {
  if (options.targets.length > 0) {
    return TARGETS.filter((target) => options.targets.includes(target.id))
  }
  return TARGETS.filter((target) => target.detect({ home: options.home }))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const selected = selectTargets(options)
  if (selected.length === 0) {
    console.log("No supported harness configuration found under", options.home)
    process.exit(0)
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
  const actions = []
  const ctxBase = {
    home: options.home,
    checkpointHome: options.checkpointHome,
    payload,
    protocol: readText(join(payload, "protocol.md")),
    dryRun: options.dryRun,
    timestamp,
    actions,
  }

  if (!ctxBase.protocol.trim()) throw new Error("payload/protocol.md is empty")

  if (!options.uninstall) {
    const shared = { ...ctxBase, target: "shared" }
    copyFile(join(payload, "precompact.mjs"), join(options.checkpointHome, "precompact.mjs"), shared)
    copyFile(join(payload, "claude-checkpoint.mjs"), join(options.checkpointHome, "claude-checkpoint.mjs"), shared)
    copyFile(join(payload, "protocol.md"), join(options.checkpointHome, "protocol.md"), shared)
    for (const harness of ["claude", "codex"]) {
      if (options.dryRun) continue
      mkdirSync(join(options.checkpointHome, "checkpoints", harness), { recursive: true })
    }
    if (!options.dryRun) {
      mkdirSync(join(options.checkpointHome, "state"), { recursive: true })
      mkdirSync(join(options.checkpointHome, "locks"), { recursive: true })
    }
  }

  for (const target of selected) {
    const ctx = { ...ctxBase, target: target.id }
    if (options.uninstall) target.uninstall(ctx)
    else target.install(ctx)
  }

  const statePath = join(options.checkpointHome, "install-state.json")
  const state = {
    version: 1,
    updatedAt: new Date().toISOString(),
    home: options.home,
    checkpointHome: options.checkpointHome,
    uninstall: options.uninstall,
    targets: selected.map((target) => target.id),
    actions,
  }
  if (!options.dryRun) {
    mkdirSync(dirname(statePath), { recursive: true })
    writeText(statePath, `${JSON.stringify(state, null, 2)}\n`, { ...ctxBase, target: "state" })
  }

  const prefix = options.dryRun ? "[dry-run] " : ""
  console.log(`${prefix}${options.uninstall ? "Uninstalled" : "Installed"} checkpoint-memory for: ${selected.map((t) => t.id).join(", ")}`)
  for (const action of actions) {
    console.log(`${prefix}${action.action.padEnd(7)} ${action.path}`)
  }
  console.log(`${prefix}state: ${statePath}`)
}

try {
  main()
} catch (error) {
  console.error(`checkpoint-memory install failed: ${error.message}`)
  process.exit(1)
}
