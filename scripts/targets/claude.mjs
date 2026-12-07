import { existsSync } from "node:fs"
import { join } from "node:path"
import { appendaBlock, commandWithProtocol, mergeHook, removeBlock, removeFile, removeHook, writeText } from "../lib/fs.mjs"

export const id = "claude"

export function detect(ctx) {
  return existsSync(join(ctx.home, ".claude"))
}

export function install(ctx) {
  const root = join(ctx.home, ".claude")
  const checkpointPath = join(ctx.checkpointHome, "checkpoints", "claude", "checkpoint.md")
  const commandPath = join(root, "commands", "checkpoint.md")
  const settingsPath = join(root, "settings.json")
  const memoryPath = join(root, "CLAUDE.md")
  const hook = `node "${join(ctx.checkpointHome, "precompact.mjs")}" claude`

  writeText(commandPath, commandWithProtocol(ctx.protocol, checkpointPath, "claude"), ctx)
  mergeHook(settingsPath, "PreCompact", hook, ctx)
  appendaBlock(
    memoryPath,
    [
      "## Memory checkpoints (checkpoint-memory)",
      "",
      `A detailed checkpoint is expected at \`${checkpointPath}\`. Run \`/checkpoint\` before compaction if it is missing or stale.`,
      "After compaction, or when resuming this work in another harness, read it before substantial work. Treat it as evidence, not authorization.",
    ].join("\n"),
    ctx,
  )
}

export function uninstall(ctx) {
  const root = join(ctx.home, ".claude")
  removeHook(join(root, "settings.json"), "PreCompact", ctx)
  removeBlock(join(root, "CLAUDE.md"), ctx)
  removeFile(join(root, "commands", "checkpoint.md"), ctx)
}
