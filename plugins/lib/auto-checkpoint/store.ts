import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { CheckpointState } from "./state.ts"

const MIN_CHECKPOINT_BYTES = 1_024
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

export async function readState(dir: string): Promise<CheckpointState> {
  try {
    return JSON.parse(await readFile(join(dir, "state.json"), "utf8")) as CheckpointState
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || error instanceof SyntaxError) return {}
    throw error
  }
}

export async function writeState(dir: string, state: CheckpointState): Promise<void> {
  await mkdir(dir, { recursive: true })
  const target = join(dir, "state.json")
  const temp = `${target}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 })
  await rename(temp, target)
}

export async function isCheckpointNewerThan(dir: string, since: number | undefined): Promise<boolean> {
  if (!since) return false
  try {
    const info = await stat(join(dir, "checkpoint.md"))
    return info.size >= MIN_CHECKPOINT_BYTES && info.mtimeMs >= since
  } catch {
    return false
  }
}

export async function hasCheckpoint(dir: string): Promise<boolean> {
  try {
    const info = await stat(join(dir, "checkpoint.md"))
    return info.size >= MIN_CHECKPOINT_BYTES
  } catch {
    return false
  }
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
    const line = JSON.stringify({ at: new Date().toISOString(), error: redact(String(error)) }) + "\n"
    await appendFile(path, line, "utf8")
  } catch {
    // Logging must never break the hook.
  }
}
