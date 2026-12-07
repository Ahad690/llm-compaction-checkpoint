#!/usr/bin/env node
import { appendFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const home = dirname(fileURLToPath(import.meta.url))
const harness = process.argv[2] === "codex" ? "codex" : "claude"
const checkpoint = join(home, "checkpoints", harness, "checkpoint.md")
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

function isFresh() {
  try {
    const info = statSync(checkpoint)
    return info.size >= 1024 && Date.now() - info.mtimeMs < 24 * 60 * 60 * 1000
  } catch {
    return false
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

if (isFresh()) {
  log(`allow compaction session=${input.session_id ?? "unknown"}`)
  process.exit(0)
}

log(`block compaction session=${input.session_id ?? "unknown"} missing=${checkpoint}`)
process.stdout.write(
  JSON.stringify({
    continue: false,
    stopReason:
      `No fresh memory checkpoint at ${checkpoint}. ` +
      `Run ${command} to write one, then compact again. ` +
      "The checkpoint records the full working state for the next harness.",
  }),
)
