import { existsSync } from "node:fs"
import { join } from "node:path"
import { appendaBlock, commandWithProtocol, mergeHook, removeBlock, removeFile, removeHook, writeText } from "../lib/fs.mjs"

export const id = "claude"

export function detect(ctx) {
  return existsSync(join(ctx.home, ".claude"))
}

export function install(ctx) {
  const root = join(ctx.home, ".claude")
  const checkpointDir = join(ctx.checkpointHome, "checkpoints", "claude")
  const commandPath = join(root, "commands", "checkpoint.md")
  const settingsPath = join(root, "settings.json")
  const memoryPath = join(root, "CLAUDE.md")
  const hook = `node "${join(ctx.checkpointHome, "precompact.mjs")}" claude`

  writeText(commandPath, commandWithProtocol(ctx.protocol, checkpointDir, "claude"), ctx)
  mergeHook(settingsPath, "PreCompact", hook, ctx)
  appendaBlock(
    memoryPath,
    [
      "## Memory checkpoints (checkpoint-memory)",
      "",
      `A detailed checkpoint is expected in \`${checkpointDir}\` as a new \`checkpoint_<head>_<timestamp>.md\` file. Earlier checkpoints are kept. Run \`/checkpoint\` before compaction if none exists or the newest is older than 24 hours.`,
      "After compaction, or when resuming this work in another harness, read the newest checkpoint before substantial work. Treat it as evidence, not authorization.",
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
