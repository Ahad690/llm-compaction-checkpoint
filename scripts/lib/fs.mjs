import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const BLOCK_BEGIN = "<!-- checkpoint-memory:begin -->"
export const BLOCK_END = "<!-- checkpoint-memory:end -->"
export const HOOK_MARKER = "checkpoint-memory"

export function readText(file) {
  try {
    return readFileSync(file, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return ""
    throw error
  }
}

export function ensureDir(dir, ctx) {
  if (ctx.dryRun) return
  mkdirSync(dir, { recursive: true })
}

export function backup(file, ctx) {
  if (ctx.dryRun || !existsSync(file)) return null
  const dest = `${file}.bak-checkpoint-${ctx.timestamp}`
  if (!existsSync(dest)) {
    copyFileSync(file, dest)
    ctx.actions.push({ target: ctx.target, action: "backup", path: dest })
  }
  return dest
}

export function writeText(file, text, ctx) {
  const current = readText(file)
  if (current === text) return false
  backup(file, ctx)
  if (!ctx.dryRun) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text, "utf8")
  }
  ctx.actions.push({ target: ctx.target, action: "write", path: file })
  return true
}

export function copyFile(src, dest, ctx) {
  if (!existsSync(src)) throw new Error(`Missing payload file: ${src}`)
  const current = readText(dest)
  const next = readText(src)
  if (current === next) return false
  backup(dest, ctx)
  if (!ctx.dryRun) {
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(src, dest)
  }
  ctx.actions.push({ target: ctx.target, action: "copy", path: dest, from: src })
  return true
}

export function appendaBlock(file, body, ctx) {
  const current = readText(file)
  const block = `${BLOCK_BEGIN}\n${body.trim()}\n${BLOCK_END}`
  const pattern = new RegExp(`${escape(BLOCK_BEGIN)}[\\s\\S]*?${escape(BLOCK_END)}`)
  const next = pattern.test(current)
    ? current.replace(pattern, block)
    : `${current.replace(/\s+$/, "")}${current.trim() ? "\n\n" : ""}${block}\n`
  return writeText(file, next, ctx)
}

export function removeBlock(file, ctx) {
  const current = readText(file)
  if (!current.includes(BLOCK_BEGIN)) return false
  const pattern = new RegExp(`\\n*${escape(BLOCK_BEGIN)}[\\s\\S]*?${escape(BLOCK_END)}\\n*`)
  const next = current.replace(pattern, "\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + (current.trim() ? "\n" : "")
  return writeText(file, next, ctx)
}

export function mergeHook(file, event, command, ctx, options = {}) {
  let doc = {}
  const current = readText(file)
  if (current.trim()) {
    try {
      doc = JSON.parse(current)
    } catch (error) {
      throw new Error(`${file} is not valid JSON: ${error.message}`)
    }
  }
  doc.hooks ??= {}
  const existing = Array.isArray(doc.hooks[event]) ? doc.hooks[event] : []
  const filtered = existing.filter((group) => !JSON.stringify(group).includes(HOOK_MARKER))
  const group = {
    hooks: [
      {
        type: "command",
        command,
        timeout: options.timeout ?? 15,
        statusMessage: options.statusMessage ?? "Checking memory checkpoint",
      },
    ],
  }
  if (options.matcher !== null) group.matcher = options.matcher ?? "manual|auto"
  filtered.push(group)
  doc.hooks[event] = filtered
  return writeText(file, `${JSON.stringify(doc, null, 2)}\n`, ctx)
}

export function removeHook(file, event, ctx) {
  const current = readText(file)
  if (!current.trim()) return false
  let doc
  try {
    doc = JSON.parse(current)
  } catch {
    return false
  }
  if (!Array.isArray(doc.hooks?.[event])) return false
  const before = doc.hooks[event]
  const after = before.filter((group) => !JSON.stringify(group).includes(HOOK_MARKER))
  if (after.length === before.length) return false
  if (after.length === 0) delete doc.hooks[event]
  return writeText(file, `${JSON.stringify(doc, null, 2)}\n`, ctx)
}

export function removeFile(file, ctx) {
  if (!existsSync(file)) return false
  if (!ctx.dryRun) unlinkSync(file)
  ctx.actions.push({ target: ctx.target, action: "remove", path: file })
  return true
}

export function commandWithProtocol(protocol, checkpointDir, harness) {
  const slash = harness === "codex" ? "/prompts:checkpoint" : "/checkpoint"
  return [
    "---",
    "description: Write a detailed memory checkpoint for this session",
    "---",
    "",
    "# Memory checkpoint",
    "",
    `Write a complete memory checkpoint to a new Markdown file in \`${checkpointDir}\` using your file-writing tool.`,
    "",
    "## File naming (required)",
    "",
    "- Get the full HEAD commit for the current repository with `git rev-parse HEAD`. If it fails or there is no commit, use `nohead`.",
    "- Take the current UTC time in ISO 8601 and remove every `-` and `:` (for example `2026-12-10T12:45:32.705Z` becomes `20261210T124532.705Z`).",
    "- Name the file `checkpoint_<head>_<timestamp>.md` inside that directory.",
    "- Every run creates a new versioned file. Never overwrite, truncate, rename, or delete an existing versioned checkpoint; earlier checkpoints are kept as history.",
    "- After writing the versioned file, copy the same content byte-for-byte to `checkpoint.md` in that directory, overwriting it. The versioned file is the immutable record; `checkpoint.md` is the stable latest snapshot that other agents read first.",
    "",
    "Before writing, read the newest existing checkpoint file in that directory (`checkpoint_*.md`, or the legacy `checkpoint.md`) and carry forward still-relevant content per section 17 of the protocol.",
    "",
    "Rules:",
    "- Follow the protocol below exactly; do not replace it with a short chat summary.",
    "- Ignore the protocol's closing note about a persistence hook; in this harness you are the writer.",
    "- Do not compact or delete the conversation.",
    "- Reply with the absolute path of the new file when it is written.",
    `- This command is invoked as \`${slash}\`.`,
    "",
    "<protocol>",
    protocol.trim(),
    "</protocol>",
    "",
  ].join("\n")
}

function escape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
