#!/usr/bin/env node
import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const apply = process.argv.includes("--apply")
const dryRun = !apply
const home = process.env.CHECKPOINT_SYNC_HOME || homedir()

function memoryRoot() {
  const configured = process.env.XDG_STATE_HOME
  const stateHome = configured && isAbsolute(configured) ? configured : join(home, ".local", "state")
  return join(stateHome, "opencode", "memory")
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex")
}

function atomicCopy(source, target) {
  const temp = `${target}.${process.pid}.tmp`
  copyFileSync(source, temp)
  renameSync(temp, target)
}

function backupSnapshot(dir, snapshot, info) {
  const history = join(dir, "history")
  mkdirSync(history, { recursive: true })
  const content = readFileSync(snapshot)
  const hash = sha256(content)
  for (const name of readdirSync(history)) {
    if (!name.endsWith(".md")) continue
    try {
      if (sha256(readFileSync(join(history, name))) === hash) return
    } catch {
      // Ignore unreadable history entries.
    }
  }
  const stamp = new Date(info.mtimeMs).toISOString().replace(/[:.]/g, "-")
  const target = join(history, `checkpoint-${stamp}.md`)
  if (existsSync(target)) return
  if (!dryRun) copyFileSync(snapshot, target)
}

function updateMetadata(dir, latestPath) {
  if (dryRun) return
  const path = join(dir, "metadata.json")
  if (!existsSync(path)) return
  try {
    const metadata = JSON.parse(readFileSync(path, "utf8"))
    metadata.latestCheckpointPath = latestPath
    metadata.latestUpdatedAt = new Date().toISOString()
    writeFileSync(path, `${JSON.stringify(metadata, null, 2)}\n`, "utf8")
  } catch {
    // Metadata is best-effort.
  }
}

function syncDir(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  const versioned = names
    .filter((name) => /^checkpoint_.*\.md$/i.test(name))
    .map((name) => {
      const path = join(dir, name)
      return { name, path, mtimeMs: statSync(path).mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (!versioned.length) return false

  const newest = versioned[0]
  const snapshot = join(dir, "checkpoint.md")
  let snapshotInfo
  try {
    snapshotInfo = statSync(snapshot)
  } catch {
    // Missing snapshot.
  }
  if (snapshotInfo && snapshotInfo.mtimeMs >= newest.mtimeMs) return false

  console.log(`${dryRun ? "would sync" : "synced"} ${dir}`)
  console.log(`  newest: ${newest.name}`)
  if (snapshotInfo) console.log(`  snapshot: ${new Date(snapshotInfo.mtimeMs).toISOString()}`)
  else console.log("  snapshot: missing")

  if (!dryRun) {
    if (snapshotInfo) backupSnapshot(dir, snapshot, snapshotInfo)
    atomicCopy(newest.path, snapshot)
    updateMetadata(dir, snapshot)
  }
  return true
}

function sessionDirs(root) {
  const dirs = []
  let projects
  try {
    projects = readdirSync(root, { withFileTypes: true })
  } catch {
    return dirs
  }
  for (const project of projects) {
    if (!project.isDirectory() || project.name.startsWith("_")) continue
    const projectDir = join(root, project.name)
    let sessions
    try {
      sessions = readdirSync(projectDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      if (["history", "state", "locks"].includes(session.name)) continue
      dirs.push(join(projectDir, session.name))
    }
  }
  return dirs
}

const targets = [
  ...sessionDirs(memoryRoot()),
  join(home, ".checkpoint-memory", "checkpoints", "claude"),
  join(home, ".checkpoint-memory", "checkpoints", "codex"),
]

let changed = 0
for (const dir of targets) {
  if (syncDir(dir)) changed++
}

console.log(`${dryRun ? "Would update" : "Updated"} ${changed} snapshot(s).`)
if (dryRun) console.log("Re-run with --apply to write the snapshots.")
