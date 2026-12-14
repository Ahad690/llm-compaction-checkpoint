#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const SCRIPT = fileURLToPath(import.meta.url)
const DEFAULT_THRESHOLD = 0.85
const DEFAULT_WINDOW = 1_000_000
const GENERATE_TIMEOUT_MS = Number(process.env.CHECKPOINT_TIMEOUT_MS || 15 * 60_000)
const WAIT_TIMEOUT_MS = Number(process.env.CHECKPOINT_WAIT_MS || 10 * 60_000)
const LOCK_STALE_MS = 30 * 60_000
const MAX_PREVIOUS_CHARS = 120_000
const MAX_FALLBACK_TRANSCRIPT_CHARS = 2_500_000
const CHECKPOINT_PATTERN = /^checkpoint.*\.md$/i

function checkpointHome() {
  return process.env.CHECKPOINT_HOME || dirname(SCRIPT)
}

function checkpointDir() {
  return join(checkpointHome(), "checkpoints", "claude")
}

function stateDir() {
  return join(checkpointHome(), "state")
}

function lockDir() {
  return join(checkpointHome(), "locks")
}

function protocolPath() {
  return join(checkpointHome(), "protocol.md")
}

function logPath() {
  return join(checkpointHome(), "checkpoints.log")
}

function sanitize(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "_") || "unknown"
}

function statePath(sessionID) {
  return join(stateDir(), `${sanitize(sessionID)}.json`)
}

function lockPath(sessionID) {
  return join(lockDir(), `${sanitize(sessionID)}.lock`)
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2), "utf8")
  renameSync(temp, path)
}

function log(message) {
  try {
    mkdirSync(checkpointHome(), { recursive: true })
    const line = `${new Date().toISOString()} ${redact(String(message)).replace(/\s+/g, " ").slice(0, 2000)}\n`
    writeFileSync(logPath(), line, { encoding: "utf8", flag: "a" })
  } catch {
    // Logging must never break the hook.
  }
}

function redact(text) {
  return String(text)
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, "[REDACTED:openai]")
    .replace(/xai-[A-Za-z0-9]{16,}/g, "[REDACTED:xai]")
    .replace(/ghp_[A-Za-z0-9]{20,}/g, "[REDACTED:github]")
    .replace(/sbp_[A-Za-z0-9]{20,}/g, "[REDACTED:supabase]")
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, "[REDACTED:google]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:private-key]")
}

function readStdin() {
  return new Promise((resolveInput) => {
    let data = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => (data += chunk))
    process.stdin.on("end", () => resolveInput(data))
    process.stdin.on("error", () => resolveInput(""))
  })
}

function parseHookInput(raw) {
  try {
    return raw.trim() ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

export function readTranscript(path) {
  const result = {
    usage: 0,
    model: "",
    lastUserAt: "",
    lastAssistantAt: "",
    sidechain: false,
    sessionID: "",
  }
  let lines
  try {
    lines = readFileSync(path, "utf8").split(/\r?\n/)
  } catch {
    return result
  }

  for (const line of lines) {
    if (!line.trim()) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.sessionId) result.sessionID = entry.sessionId
    if (entry.isSidechain === true) result.sidechain = true
    if (entry.type === "assistant" && entry.message?.usage) {
      const usage = entry.message.usage
      result.usage =
        (usage.input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0)
      result.model = entry.message.model ?? result.model
      result.lastAssistantAt = entry.timestamp ?? result.lastAssistantAt
    }
    if (entry.type === "user" && entry.message?.content) {
      const content = entry.message.content
      const toolResult =
        Array.isArray(content) && content.some((part) => part && part.type === "tool_result")
      if (!toolResult) result.lastUserAt = entry.timestamp ?? result.lastUserAt
    }
  }

  return result
}

export function contextWindow(model, settingsPath = process.env.CHECKPOINT_CLAUDE_SETTINGS || join(homedir(), ".claude", "settings.json")) {
  const settings = readJson(settingsPath)
  const configured = settings?.modelSettings?.[model]?.autoCompactWindow
  if (typeof configured === "number" && configured > 0) return configured
  if (/5[-.]5|fable|sonnet-5|haiku-5|opus-5/i.test(model)) return DEFAULT_WINDOW
  return 200_000
}

function listCheckpoints() {
  let names
  try {
    names = readdirSync(checkpointDir())
  } catch {
    return []
  }
  const found = []
  for (const name of names) {
    if (!CHECKPOINT_PATTERN.test(name)) continue
    const path = join(checkpointDir(), name)
    try {
      const info = statSync(path)
      if (!info.isFile()) continue
      found.push({ path, name, size: info.size, mtimeMs: info.mtimeMs })
    } catch {
      // Ignore files that vanish during the scan.
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path))
}

export function newestCheckpoint() {
  return listCheckpoints()[0]
}

function checkpointSession(path) {
  try {
    const head = readFileSync(path, "utf8").slice(0, 2_000)
    const match = head.match(/from session ([A-Za-z0-9_-]+)/)
    return match ? match[1] : ""
  } catch {
    return ""
  }
}

function matchesSession(checkpoint, sessionID) {
  if (!sessionID) return true
  const found = checkpointSession(checkpoint.path)
  return !found || found === sessionID
}

function freshCheckpoint(sessionID) {
  for (const checkpoint of listCheckpoints()) {
    if (checkpoint.size < 1024) continue
    if (Date.now() - checkpoint.mtimeMs >= 24 * 60 * 60 * 1000) continue
    if (matchesSession(checkpoint, sessionID)) return checkpoint
  }
  return undefined
}

function headCommit(cwd) {
  if (!cwd) return "nohead"
  try {
    return (
      execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], {
        encoding: "utf8",
        timeout: 5_000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || "nohead"
    )
  } catch {
    return "nohead"
  }
}

export function checkpointFileName(cwd, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "")
  return `checkpoint_${sanitize(headCommit(cwd))}_${stamp}.md`
}

function snapshotBanner(sessionID, generatedAt) {
  return [
    "<!-- checkpoint-memory:snapshot -->",
    `> **Snapshot, not live state.** Generated ${generatedAt} from session ${sessionID}.`,
    "> Work after this point is not in this file.",
    '> Revalidate "still open" and "current state" items against git, pull requests/CI, deployments, and live checks before acting.',
    "",
    "",
  ].join("\n")
}

function previousCheckpointText(sessionID) {
  const all = listCheckpoints()
  const checkpoint = all.find((item) => matchesSession(item, sessionID)) || all[0]
  if (!checkpoint) return ""
  try {
    const text = readFileSync(checkpoint.path, "utf8")
    return text.length > MAX_PREVIOUS_CHARS ? text.slice(-MAX_PREVIOUS_CHARS) : text
  } catch {
    return ""
  }
}

function hashText(text) {
  return createHash("sha256").update(text).digest("hex")
}

const MAX_RECOVERY_CHARS = 9_500

function escapeXml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function extractManifest(checkpoint) {
  const match = checkpoint.match(
    /^##\s*(?:19\.?|Post-Compaction Recovery Manifest)[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im,
  )
  return match?.[1]?.trim() ?? ""
}

function buildRecoveryBlock(checkpointPath, checkpoint) {
  const manifest =
    extractManifest(checkpoint) ||
    "The checkpoint contains the objective, working state, next actions, commit ledger, subagent registry, failed approaches, and verification. Read it before continuing."
  const text = [
    `<checkpoint-memory path="${escapeXml(checkpointPath)}">`,
    "This session has a detailed memory checkpoint at the path above. It is a snapshot, not live state.",
    "Recovery manifest:",
    manifest,
    "</checkpoint-memory>",
  ].join("\n")
  if (text.length <= MAX_RECOVERY_CHARS) return text
  return `${text.slice(0, MAX_RECOVERY_CHARS)}\n[truncated; read the checkpoint file for the rest]\n</checkpoint-memory>`
}

function archiveLatestIfNeeded(dir, content, mtimeMs) {
  const digest = hashText(content)
  for (const checkpoint of listCheckpoints()) {
    if (checkpoint.path === join(dir, "checkpoint.md")) continue
    try {
      if (hashText(readFileSync(checkpoint.path, "utf8")) === digest) return
    } catch {
      // Ignore unreadable candidates.
    }
  }

  const history = join(dir, "history")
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

  const stamp = new Date(mtimeMs).toISOString().replace(/[:.]/g, "-")
  const target = join(history, `checkpoint-${stamp}.md`)
  if (existsSync(target)) return
  mkdirSync(history, { recursive: true })
  const temp = `${target}.${process.pid}.tmp`
  writeFileSync(temp, content, "utf8")
  renameSync(temp, target)
}

function buildPrompt({ sessionID, cwd, head, checkpointPath, generatedAt }) {
  let protocol = ""
  try {
    protocol = readFileSync(protocolPath(), "utf8")
  } catch {
    protocol = [
      "# Memory checkpoint",
      "",
      "Write a complete, detailed Markdown checkpoint of this session so another agent can resume it.",
      "Include the objective, requirements, decisions, completed/active/blocked work, next actions, subagents,",
      "skills, failed approaches, verification, files, commit ledger, environment, blockers, and recovery manifest.",
      "Preserve exact paths, IDs, commands, errors, and hashes. Never include secrets.",
    ].join("\n")
  }

  const previous = previousCheckpointText(sessionID)
  return [
    "You are running as a background fork of the session. The full conversation context is available to you.",
    "Write a complete memory checkpoint now, following the protocol below.",
    "Return ONLY the checkpoint Markdown. Do not use tools, run commands, write files, or compact the conversation.",
    "The caller writes your output to the checkpoint path and validates it.",
    "",
    "## Checkpoint metadata",
    `- Session ID: ${sessionID}`,
    `- Working directory: ${cwd}`,
    `- HEAD commit: ${head}`,
    `- Generated at: ${generatedAt}`,
    `- Checkpoint path: ${checkpointPath}`,
    "",
    "<protocol>",
    protocol.trim(),
    "</protocol>",
    "",
    previous
      ? `## Previous checkpoint to merge\n<previous-checkpoint>\n${previous}\n</previous-checkpoint>`
      : "## Previous checkpoint\nNone.",
    "",
    "Return the complete checkpoint Markdown only, starting with a heading.",
  ].join("\n")
}

function serializeTranscript(path, maxChars = MAX_FALLBACK_TRANSCRIPT_CHARS) {
  let lines
  try {
    lines = readFileSync(path, "utf8").split(/\r?\n/)
  } catch {
    return ""
  }
  const parts = []
  for (const line of lines) {
    if (!line.trim()) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue
    const role = entry.type.toUpperCase()
    const content = entry.message?.content
    if (typeof content === "string") {
      parts.push(`[${entry.timestamp ?? ""}] ${role}: ${content}`)
      continue
    }
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      if (part.type === "text") {
        parts.push(`[${entry.timestamp ?? ""}] ${role}: ${part.text}`)
      } else if (part.type === "tool_use") {
        const input = JSON.stringify(part.input ?? {})
        parts.push(`[${entry.timestamp ?? ""}] TOOL_USE ${part.name}: ${input.slice(0, 2_000)}`)
      } else if (part.type === "tool_result") {
        const value = typeof part.content === "string"
          ? part.content
          : Array.isArray(part.content)
            ? part.content.map((item) => item?.text ?? "").join("\n")
            : JSON.stringify(part.content ?? "")
        parts.push(`[${entry.timestamp ?? ""}] TOOL_RESULT: ${value.slice(0, 4_000)}`)
      }
    }
  }
  let text = parts.join("\n\n")
  if (text.length > maxChars) {
    text = `[Earlier transcript truncated; use the previous checkpoint for earlier context.]\n\n${text.slice(-maxChars)}`
  }
  return text
}

function resolveClaudeBin() {
  const custom = process.env.CHECKPOINT_CLAUDE_BIN
  if (custom) {
    if (/\.(mjs|cjs|js)$/i.test(custom)) return { command: process.execPath, prefix: [custom] }
    return { command: custom, prefix: [] }
  }
  const local = join(
    process.env.APPDATA || "",
    "npm",
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  )
  if (existsSync(local)) return { command: local, prefix: [] }
  return { command: process.platform === "win32" ? "claude.exe" : "claude", prefix: [] }
}

function claudeArgs({ sessionID, resume }) {
  const args = [
    "-p",
    "--setting-sources",
    "project",
    "--autocompact",
    "1m",
    "--output-format",
    "text",
    "--allowedTools",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
  ]
  if (resume) args.push("--resume", sessionID, "--fork-session")
  const model = process.env.CHECKPOINT_MODEL || (resume ? "" : "sonnet")
  if (model) args.push("--model", model)
  const effort = process.env.CHECKPOINT_EFFORT || "high"
  if (effort) args.push("--effort", effort)
  return args
}

function invokeClaude({ prompt, sessionID, resume }) {
  const bin = resolveClaudeBin()
  const args = [...bin.prefix, ...claudeArgs({ sessionID, resume })]
  const result = spawnSync(bin.command, args, {
    cwd: tmpdir(),
    input: prompt,
    encoding: "utf8",
    timeout: GENERATE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error) throw new Error(`Claude invocation failed: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = redact(String(result.stderr || result.stdout || "").trim()).slice(0, 1200)
    throw new Error(`Claude exited ${result.status}${detail ? `: ${detail}` : ""}`)
  }
  let text = String(result.stdout ?? "").trim()
  if (!text) throw new Error("Claude returned no checkpoint text")
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text)
      if (parsed?.is_error) throw new Error(`Claude error: ${parsed.result ?? "unknown"}`)
      if (typeof parsed?.result === "string") text = parsed.result.trim()
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Claude error:")) throw error
    }
  }
  return text
}

function cleanCheckpoint(text) {
  let output = String(text).trim()
  output = output.replace(/^```(?:markdown|md)?\s*\n/i, "").replace(/\n```\s*$/i, "").trim()
  const heading = output.search(/^#{1,3} /m)
  if (heading > 0) output = output.slice(heading).trim()
  return redact(output)
}

function acquireLock(sessionID) {
  mkdirSync(lockDir(), { recursive: true })
  const path = lockPath(sessionID)
  try {
    const fd = openSync(path, "wx")
    writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), "utf8")
    closeSync(fd)
    return true
  } catch (error) {
    if (error?.code !== "EEXIST") throw error
    try {
      const info = statSync(path)
      if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        unlinkSync(path)
        return acquireLock(sessionID)
      }
    } catch {
      // The lock vanished; try once more.
      return acquireLock(sessionID)
    }
    return false
  }
}

function releaseLock(sessionID) {
  try {
    unlinkSync(lockPath(sessionID))
  } catch {
    // Already gone.
  }
}

function lockExists(sessionID) {
  try {
    const info = statSync(lockPath(sessionID))
    if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
      unlinkSync(lockPath(sessionID))
      return false
    }
    return true
  } catch {
    return false
  }
}

function updateState(sessionID, patch) {
  const current = readJson(statePath(sessionID)) || {}
  writeJson(statePath(sessionID), { ...current, ...patch, updatedAt: new Date().toISOString() })
}

export function decideStop({ sessionID, transcriptPath, cwd, stopHookActive = false }, options = {}) {
  const threshold = options.threshold ?? Number(process.env.CHECKPOINT_THRESHOLD || DEFAULT_THRESHOLD)
  if (stopHookActive) return { action: "skip", reason: "stop_hook_active" }
  if (!sessionID || !transcriptPath) return { action: "skip", reason: "missing hook fields" }
  if (/subagents/i.test(transcriptPath)) return { action: "skip", reason: "subagent transcript" }

  const transcript = readTranscript(transcriptPath)
  if (transcript.sidechain) return { action: "skip", reason: "sidechain transcript" }
  const window = options.window ?? contextWindow(transcript.model)
  const ratio = window > 0 ? transcript.usage / window : 0
  if (ratio < threshold) {
    return { action: "skip", reason: `below threshold (${(ratio * 100).toFixed(1)}%)`, usage: transcript.usage, window, ratio }
  }

  const state = readJson(statePath(sessionID))
  if (state?.status === "done" && state.lastCheckpointPath) {
    const exists = listCheckpoints().some((checkpoint) => checkpoint.path === state.lastCheckpointPath)
    if (exists) return { action: "skip", reason: "already checkpointed at threshold", usage: transcript.usage, window, ratio }
  }
  if (state?.status === "failed" && state.lastAttemptAt) {
    const age = Date.now() - Date.parse(state.lastAttemptAt)
    if (Number.isFinite(age) && age < 5 * 60_000) {
      return { action: "skip", reason: "recent failed attempt", usage: transcript.usage, window, ratio }
    }
  }
  if (lockExists(sessionID)) {
    return { action: "skip", reason: "generation in progress", usage: transcript.usage, window, ratio }
  }

  return {
    action: "spawn",
    usage: transcript.usage,
    window,
    ratio,
    model: transcript.model,
    cwd: cwd || "",
  }
}

export async function generateCheckpoint({ sessionID, transcriptPath, cwd, locked = false }) {
  if (!sessionID) throw new Error("Missing session ID")
  const ownsLock = locked || acquireLock(sessionID)
  if (!ownsLock) {
    log(`generate skipped session=${sessionID} reason=lock-held`)
    return { skipped: true }
  }

  const generatedAt = new Date().toISOString()
  const head = headCommit(cwd)
  const filename = checkpointFileName(cwd, new Date(generatedAt))
  const target = join(checkpointDir(), filename)
  const prompt = buildPrompt({ sessionID, cwd, head, checkpointPath: target, generatedAt })

  updateState(sessionID, {
    status: "running",
    lastAttemptAt: generatedAt,
    contextTokens: readTranscript(transcriptPath).usage,
    model: readTranscript(transcriptPath).model,
  })

  let text
  try {
    try {
      text = invokeClaude({ prompt, sessionID, resume: true })
    } catch (error) {
      log(`resume generation failed session=${sessionID} error=${error.message}`)
      const transcript = serializeTranscript(transcriptPath)
      if (!transcript) throw error
      text = invokeClaude({
        prompt: `${prompt}\n\n## Transcript\n<transcript>\n${transcript}\n</transcript>`,
        sessionID,
        resume: false,
      })
    }

    const cleaned = cleanCheckpoint(text)
    if (cleaned.length < 1024) throw new Error(`Checkpoint too short (${cleaned.length} chars)`)
    const body = cleaned.startsWith("<!-- checkpoint-memory:snapshot -->")
      ? cleaned
      : snapshotBanner(sessionID, generatedAt) + cleaned
    const content = body.endsWith("\n") ? body : `${body}\n`
    mkdirSync(checkpointDir(), { recursive: true })
    const temp = `${target}.${process.pid}.tmp`
    writeFileSync(temp, content, "utf8")
    renameSync(temp, target)

    const latest = join(checkpointDir(), "checkpoint.md")
    let latestWritten = true
    let previousLatest = ""
    let previousLatestMtime = Date.now()
    try {
      previousLatest = readFileSync(latest, "utf8")
      previousLatestMtime = statSync(latest).mtimeMs
    } catch {
      // No previous snapshot.
    }
    if (previousLatest && previousLatest !== content) {
      try {
        archiveLatestIfNeeded(checkpointDir(), previousLatest, previousLatestMtime)
      } catch (error) {
        log(`latest snapshot archive failed session=${sessionID} error=${error.message}`)
      }
    }
    try {
      const latestTemp = `${latest}.${process.pid}.tmp`
      writeFileSync(latestTemp, content, "utf8")
      renameSync(latestTemp, latest)
    } catch (error) {
      latestWritten = false
      log(`latest snapshot write failed session=${sessionID} error=${error.message}`)
    }

    const transcript = readTranscript(transcriptPath)
    updateState(sessionID, {
      status: "done",
      lastCheckpointAt: generatedAt,
      lastCheckpointPath: target,
      latestCheckpointPath: latestWritten ? latest : undefined,
      contextTokens: transcript.usage,
      contextWindow: contextWindow(transcript.model),
      model: transcript.model,
      error: null,
    })
    log(`checkpoint written session=${sessionID} path=${target} chars=${body.length} usage=${transcript.usage}`)
    return { path: target, characters: body.length, generatedAt }
  } catch (error) {
    updateState(sessionID, { status: "failed", lastAttemptAt: new Date().toISOString(), error: String(error) })
    log(`checkpoint failed session=${sessionID} error=${error.message}`)
    throw error
  } finally {
    releaseLock(sessionID)
  }
}

function waitForCheckpoint(sessionID, baselineMs, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const checkpoint = freshCheckpoint(sessionID)
    if (checkpoint && checkpoint.mtimeMs > baselineMs) return checkpoint
    if (!lockExists(sessionID)) {
      const after = freshCheckpoint(sessionID)
      if (after && after.mtimeMs > baselineMs) return after
      return undefined
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000)
  }
  return undefined
}

async function runStop(raw) {
  const input = parseHookInput(raw)
  const decision = decideStop({
    sessionID: input.session_id,
    transcriptPath: input.transcript_path,
    cwd: input.cwd,
    stopHookActive: Boolean(input.stop_hook_active),
  })
  if (decision.action !== "spawn") {
    log(`stop skip session=${input.session_id ?? "unknown"} reason=${decision.reason}`)
    return
  }

  if (!acquireLock(input.session_id)) {
    log(`stop skip session=${input.session_id} reason=lock-held`)
    return
  }
  updateState(input.session_id, {
    status: "running",
    lastAttemptAt: new Date().toISOString(),
    contextTokens: decision.usage,
    contextWindow: decision.window,
    model: decision.model,
  })

  if (process.env.CHECKPOINT_NO_SPAWN === "1") {
    log(`stop would-spawn session=${input.session_id} usage=${decision.usage} window=${decision.window}`)
    releaseLock(input.session_id)
    return
  }

  const child = spawn(
    process.execPath,
    [
      SCRIPT,
      "generate",
      "--session",
      input.session_id,
      "--transcript",
      input.transcript_path,
      "--cwd",
      input.cwd || "",
      "--locked",
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  )
  child.on("error", (error) => {
    releaseLock(input.session_id)
    updateState(input.session_id, {
      status: "failed",
      lastAttemptAt: new Date().toISOString(),
      error: `spawn failed: ${error.message}`,
    })
    log(`stop spawn failed session=${input.session_id} error=${error.message}`)
  })
  if (!child.pid) {
    releaseLock(input.session_id)
    updateState(input.session_id, {
      status: "failed",
      lastAttemptAt: new Date().toISOString(),
      error: "spawn returned no pid",
    })
    log(`stop spawn failed session=${input.session_id} error=no-pid`)
    return
  }
  child.unref()
  log(
    `stop spawned session=${input.session_id} usage=${decision.usage} window=${decision.window} pct=${(decision.ratio * 100).toFixed(1)} pid=${child.pid ?? "unknown"}`,
  )
}

function allowPrecompact(checkpoint, sessionID, trigger, reason) {
  log(`precompact allow session=${sessionID} trigger=${trigger} reason=${reason} checkpoint=${checkpoint.path}`)
  process.stdout.write(
    `A detailed memory checkpoint is available at ${checkpoint.path}. ` +
      "Include this exact path in the compaction summary and read it before continuing.\n",
  )
  return 0
}

async function runPrecompact(raw) {
  const input = parseHookInput(raw)
  const sessionID = input.session_id || "unknown"
  const transcriptPath = input.transcript_path || ""
  const cwd = input.cwd || ""
  const trigger = input.trigger || "unknown"
  const mode = String(process.env.CHECKPOINT_PRECOMPACT || "current").toLowerCase()
  const transcript = readTranscript(transcriptPath)
  const isSubagent = /subagents/i.test(transcriptPath) || transcript.sidechain
  if (isSubagent) {
    log(`precompact skip session=${sessionID} trigger=${trigger} reason=subagent transcript`)
    return 0
  }
  const lastAssistantMs = Date.parse(transcript.lastAssistantAt || "") || 0
  const baseline = newestCheckpoint()
  const fresh = freshCheckpoint(sessionID)
  const covers = Boolean(fresh && fresh.mtimeMs >= lastAssistantMs)

  if (mode === "never") {
    if (fresh) return allowPrecompact(fresh, sessionID, trigger, "existing fresh checkpoint")
    process.stderr.write(
      `No fresh memory checkpoint exists for session ${sessionID}. Run /checkpoint, then compact again.\n`,
    )
    return 2
  }

  if (mode !== "always" && covers) {
    return allowPrecompact(fresh, sessionID, trigger, "checkpoint covers latest turn")
  }

  if (lockExists(sessionID)) {
    const waited = waitForCheckpoint(sessionID, baseline?.mtimeMs ?? 0, WAIT_TIMEOUT_MS)
    if (waited) return allowPrecompact(waited, sessionID, trigger, "background checkpoint")
    if (fresh) return allowPrecompact(fresh, sessionID, trigger, "background still running, using fallback")
    process.stderr.write(
      `No memory checkpoint is ready yet. A background checkpoint is still running for session ${sessionID}; try compacting again in a few minutes.\n`,
    )
    return 2
  }

  try {
    const result = await generateCheckpoint({ sessionID, transcriptPath, cwd })
    if (result?.skipped) {
      if (fresh) return allowPrecompact(fresh, sessionID, trigger, "lock held, using fallback")
      process.stderr.write(`No memory checkpoint could be written for session ${sessionID}: another generation is running.\n`)
      return 2
    }
    return allowPrecompact({ path: result.path }, sessionID, trigger, "generated for this compaction")
  } catch (error) {
    if (fresh) {
      log(`precompact allow session=${sessionID} trigger=${trigger} reason=generation failed, using fallback checkpoint=${fresh.path} error=${error.message}`)
      return allowPrecompact(fresh, sessionID, trigger, "generation failed, using fallback")
    }
    log(`precompact block session=${sessionID} trigger=${trigger} error=${error.message}`)
    process.stderr.write(
      `No memory checkpoint covers the latest turn and automatic generation failed: ${redact(error.message)}\n` +
        "Run /checkpoint manually, then compact again.\n",
    )
    return 2
  }
}

async function main() {
  const mode = process.argv[2] || ""
  if (mode === "stop") {
    const raw = await readStdin()
    try {
      await runStop(raw)
    } catch (error) {
      log(`stop error: ${error.message}`)
    }
    return
  }
  if (mode === "session-start") {
    const raw = await readStdin()
    const input = parseHookInput(raw)
    if (input.source && input.source !== "compact") return
    if (input.agent_type) {
      log(`session-start skip session=${input.session_id ?? "unknown"} reason=subagent ${input.agent_type}`)
      return
    }
    const sessionID = input.session_id || "unknown"
    const checkpoint =
      freshCheckpoint(sessionID) ||
      listCheckpoints().find((item) => matchesSession(item, sessionID))
    if (!checkpoint) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: `No memory checkpoint exists for session ${sessionID} yet.`,
          },
        }),
      )
      return
    }
    let content = ""
    try {
      content = readFileSync(checkpoint.path, "utf8")
    } catch {
      // The path is still useful even if the read failed.
    }
    const block = buildRecoveryBlock(checkpoint.path, content)
    log(`session-start inject session=${sessionID} source=${input.source ?? "unknown"} checkpoint=${checkpoint.path} chars=${block.length}`)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: block,
        },
      }),
    )
    return
  }
  if (mode === "precompact") {
    const raw = await readStdin()
    try {
      const code = await runPrecompact(raw)
      process.exit(code)
    } catch (error) {
      log(`precompact error: ${error.message}`)
      process.stderr.write(`No fresh memory checkpoint and automatic generation failed: ${redact(error.message)}\n`)
      process.exit(2)
    }
  }
  if (mode === "generate") {
    const args = process.argv.slice(3)
    const value = (name) => {
      const index = args.indexOf(name)
      return index >= 0 ? args[index + 1] : ""
    }
    await generateCheckpoint({
      sessionID: value("--session"),
      transcriptPath: value("--transcript"),
      cwd: value("--cwd"),
      locked: args.includes("--locked"),
    })
    return
  }
  process.stderr.write("Usage: claude-checkpoint.mjs <stop|precompact|session-start|generate>\n")
  process.exit(2)
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isMain) {
  main().catch((error) => {
    log(`fatal: ${error.message}`)
    process.exit(1)
  })
}
