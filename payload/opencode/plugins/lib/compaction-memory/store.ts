import { existsSync } from "node:fs"
import { appendFile, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"

const MAX_LOG_BYTES = 256 * 1_024
const CHECKPOINT_PATTERN = /^checkpoint.*\.md$/i

function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_") || "unknown"
}

function sanitizeHead(head: string): string {
  const value = String(head ?? "").trim().replace(/[^A-Za-z0-9_-]/g, "")
  return value || "nohead"
}

export function memoryRoot(home = homedir()): string {
  const configured = process.env.XDG_STATE_HOME
  const stateHome = configured && isAbsolute(configured) ? configured : join(home, ".local", "state")
  return join(stateHome, "opencode", "memory")
}

export function checkpointDir(projectID: string, sessionID: string): string {
  return join(memoryRoot(), sanitize(projectID || "project"), sanitize(sessionID || "session"))
}

export function checkpointFileName(head: string, now = new Date()): string {
  // ISO 8601 basic UTC: 20261210T124532.705Z. This matches the existing
  // Codex/Claude archives and is safe on Windows.
  const stamp = now.toISOString().replace(/[-:]/g, "")
  return `checkpoint_${sanitizeHead(head)}_${stamp}.md`
}

export async function listCheckpoints(dir: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }

  const found: Array<{ path: string; mtimeMs: number }> = []
  for (const entry of entries) {
    if (!entry.isFile() || !CHECKPOINT_PATTERN.test(entry.name)) continue
    const path = join(dir, entry.name)
    try {
      const info = await stat(path)
      found.push({ path, mtimeMs: info.mtimeMs })
    } catch {
      // A file that vanished between readdir and stat is not a candidate.
    }
  }

  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path))
    .map((item) => item.path)
}

export async function latestCheckpointPath(dir: string): Promise<string> {
  return (await listCheckpoints(dir))[0] ?? ""
}

export async function readCheckpoint(dir: string): Promise<string> {
  const path = await latestCheckpointPath(dir)
  if (!path) return ""
  return readFile(path, "utf8")
}

export async function nextCheckpointPath(dir: string, head: string, now = new Date()): Promise<string> {
  await mkdir(dir, { recursive: true })
  const base = checkpointFileName(head, now)
  for (let attempt = 1; ; attempt++) {
    const name = attempt === 1 ? base : base.replace(/\.md$/, `-${attempt}.md`)
    const path = join(dir, name)
    if (!existsSync(path)) return path
  }
}

export async function writeCheckpoint(path: string, markdown: string): Promise<{ path: string }> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, markdown, { encoding: "utf8", mode: 0o600 })
  await rename(temp, path)
  return { path }
}

export async function writeLatestCheckpoint(dir: string, markdown: string): Promise<string> {
  const target = join(dir, "checkpoint.md")
  let previous = ""
  let previousMtime = Date.now()
  try {
    previous = await readFile(target, "utf8")
    previousMtime = (await stat(target)).mtimeMs
  } catch {
    // No previous snapshot.
  }
  if (previous && previous !== markdown) {
    try {
      await archiveSnapshotIfNeeded(dir, previous, previousMtime)
    } catch (error) {
      await logFailure(dir, error)
    }
  }
  await mkdir(dir, { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  await writeFile(temp, markdown, { encoding: "utf8", mode: 0o600 })
  await rename(temp, target)
  return target
}

async function archiveSnapshotIfNeeded(dir: string, content: string, mtimeMs: number): Promise<void> {
  const digest = createHash("sha256").update(content).digest("hex")
  const versioned = await listCheckpoints(dir)
  for (const path of versioned) {
    if (path === join(dir, "checkpoint.md")) continue
    try {
      if (createHash("sha256").update(await readFile(path, "utf8")).digest("hex") === digest) return
    } catch {
      // Ignore unreadable candidates.
    }
  }

  const history = join(dir, "history")
  try {
    for (const name of await readdir(history)) {
      if (!name.endsWith(".md")) continue
      try {
        if (createHash("sha256").update(await readFile(join(history, name), "utf8")).digest("hex") === digest) return
      } catch {
        // Ignore unreadable history entries.
      }
    }
  } catch {
    // No history yet.
  }

  const stamp = new Date(mtimeMs).toISOString().replace(/[:.]/g, "-")
  const target = join(history, `checkpoint-${stamp}.md`)
  if (existsSync(target)) return
  await mkdir(history, { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  await writeFile(temp, content, { encoding: "utf8", mode: 0o600 })
  await rename(temp, target)
}

export async function writeMetadata(dir: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true })
  const target = join(dir, "metadata.json")
  const temp = `${target}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 })
  await rename(temp, target)
}

function redact(value: string): string {
  return value
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, "[REDACTED:openai]")
    .replace(/xai-[A-Za-z0-9]{16,}/g, "[REDACTED:xai]")
    .replace(/ghp_[A-Za-z0-9]{20,}/g, "[REDACTED:github]")
    .replace(/sbp_[A-Za-z0-9]{20,}/g, "[REDACTED:supabase]")
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, "[REDACTED:google]")
}

export async function logFailure(dir: string, error: unknown): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
    const path = join(dir, "errors.log")
    try {
      const info = await stat(path)
      if (info.size > MAX_LOG_BYTES) await rename(path, `${path}.1`).catch(() => {})
    } catch {
      // No log yet.
    }
    await appendFile(path, JSON.stringify({ at: new Date().toISOString(), error: redact(String(error)) }) + "\n", "utf8")
  } catch {
    // Logging must never break compaction.
  }
}
