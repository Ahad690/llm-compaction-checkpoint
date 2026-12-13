#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const home = dirname(fileURLToPath(import.meta.url))
const harness = process.argv[2] === "codex" ? "codex" : "claude"
const checkpointDir = join(home, "checkpoints", harness)
const command = harness === "codex" ? "/prompts:checkpoint" : "/checkpoint"

function log(message) {
  try {
    appendFileSync(join(home, "precompact.log"), `${new Date().toISOString()} ${message}\n`)
  } catch {
    // Never break the hook.
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => (data += chunk))
    process.stdin.on("end", () => resolve(data))
    process.stdin.on("error", () => resolve(""))
  })
}

function newestCheckpoint() {
  let newest
  let names
  try {
    names = readdirSync(checkpointDir)
  } catch {
    return undefined
  }
  for (const name of names) {
    if (!/^checkpoint.*\.md$/i.test(name)) continue
    const path = join(checkpointDir, name)
    try {
      const info = statSync(path)
      if (!info.isFile()) continue
      if (!newest || info.mtimeMs > newest.mtimeMs) {
        newest = { path, size: info.size, mtimeMs: info.mtimeMs }
      }
    } catch {
      // Ignore files that vanish during the scan.
    }
  }
  return newest
}

function isFresh(checkpoint) {
  return Boolean(checkpoint) && checkpoint.size >= 1024 && Date.now() - checkpoint.mtimeMs < 24 * 60 * 60 * 1000
}

function hashText(text) {
  return createHash("sha256").update(text).digest("hex")
}

function archiveSnapshot(snapshot) {
  let content
  let info
  try {
    content = readFileSync(snapshot, "utf8")
    info = statSync(snapshot)
  } catch {
    return
  }
  const digest = hashText(content)
  try {
    for (const name of readdirSync(checkpointDir)) {
      if (!/^checkpoint_.*\.md$/i.test(name)) continue
      try {
        if (hashText(readFileSync(join(checkpointDir, name), "utf8")) === digest) return
      } catch {
        // Ignore unreadable candidates.
      }
    }
  } catch {
    // No checkpoint directory.
  }
  const history = join(checkpointDir, "history")
  try {
    for (const name of readdirSync(history)) {
      if (!name.endsWith(".md")) continue
      try {
        if (hashText(readFileSync(join(history, name), "utf8")) === digest) return
      } catch {
        // Ignore unreadable history entries.
      }
    }
  } catch {
    // No history yet.
  }
  const stamp = new Date(info.mtimeMs).toISOString().replace(/[:.]/g, "-")
  const target = join(history, `checkpoint-${stamp}.md`)
  if (existsSync(target)) return
  try {
    mkdirSync(history, { recursive: true })
    writeFileSync(target, content, "utf8")
  } catch {
    // Archiving is best-effort; never break the guard.
  }
}

function syncLatestSnapshot(latest) {
  if (!latest) return
  const snapshot = join(checkpointDir, "checkpoint.md")
  if (latest.path === snapshot) return
  try {
    const current = statSync(snapshot)
    if (current.mtimeMs >= latest.mtimeMs) return
  } catch {
    // Missing snapshot; create it.
  }
  archiveSnapshot(snapshot)
  try {
    const temp = `${snapshot}.${process.pid}.tmp`
    copyFileSync(latest.path, temp)
    renameSync(temp, snapshot)
  } catch {
    // Snapshot is best-effort; never break the guard.
  }
}

const raw = await readStdin()
let input = {}
try {
  input = raw.trim() ? JSON.parse(raw) : {}
} catch (error) {
  log(`unparseable hook input: ${error.message}`)
  process.exit(0)
}

const checkpoint = newestCheckpoint()
syncLatestSnapshot(checkpoint)
if (isFresh(checkpoint)) {
  log(`allow compaction session=${input.session_id ?? "unknown"} checkpoint=${checkpoint.path}`)
  process.exit(0)
}

const reason =
  `No fresh memory checkpoint in ${checkpointDir}. ` +
  `Run ${command} to write a new checkpoint_<head>_<timestamp>.md file, then compact again. ` +
  "Earlier checkpoints are kept; the guard reads the newest one."
log(`block compaction session=${input.session_id ?? "unknown"} dir=${checkpointDir} newest=${checkpoint?.path ?? "none"}`)

if (harness === "codex") {
  // Codex uses the common hook schema: stop the turn with a reason.
  process.stdout.write(JSON.stringify({ continue: false, stopReason: reason }))
  process.exit(0)
}

// Claude Code blocks PreCompact with exit code 2 and the reason on stderr.
process.stderr.write(`${reason}\n`)
process.exit(2)
