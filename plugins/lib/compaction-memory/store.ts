import { appendFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const MAX_HISTORY = 20
const MAX_LOG_BYTES = 256 * 1_024

function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_") || "unknown"
}

export function memoryRoot(home = homedir()): string {
  const configured = process.env.XDG_STATE_HOME
  const stateHome = configured && isAbsolute(configured) ? configured : join(home, ".local", "state")
  return join(stateHome, "opencode", "memory")
}

export function checkpointDir(projectID: string, sessionID: string): string {
  return join(memoryRoot(), sanitize(projectID || "project"), sanitize(sessionID || "session"))
}

export async function readCheckpoint(dir: string): Promise<string> {
  try {
    return await readFile(join(dir, "checkpoint.md"), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw error
  }
}

export async function writeCheckpoint(dir: string, markdown: string, now = new Date()): Promise<{ path: string; history?: string }> {
  await mkdir(join(dir, "history"), { recursive: true })
  const target = join(dir, "checkpoint.md")
  const previous = await readCheckpoint(dir)
  let history: string | undefined
  if (previous) {
    const stamp = now.toISOString().replace(/[:.]/g, "-")
    history = join(dir, "history", `checkpoint-${stamp}.md`)
    await writeFile(history, previous, { encoding: "utf8", mode: 0o600 })
    await pruneHistory(dir)
  }
  const temp = `${target}.${randomUUID()}.tmp`
  await writeFile(temp, markdown, { encoding: "utf8", mode: 0o600 })
  await rename(temp, target)
  return { path: target, ...(history ? { history } : {}) }
}

async function pruneHistory(dir: string): Promise<void> {
  try {
    const files = (await readdir(join(dir, "history"))).sort()
    for (const file of files.slice(0, Math.max(0, files.length - MAX_HISTORY))) {
      await unlink(join(dir, "history", file))
    }
  } catch {
    // History is best-effort.
  }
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
