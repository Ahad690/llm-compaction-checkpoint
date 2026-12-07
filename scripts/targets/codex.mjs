import { existsSync } from "node:fs"
import { join } from "node:path"
import { appendaBlock, commandWithProtocol, mergeHook, removeBlock, removeFile, removeHook, writeText } from "../lib/fs.mjs"

export const id = "codex"

export function detect(ctx) {
  return existsSync(join(ctx.home, ".codex"))
}

export function install(ctx) {
  const root = join(ctx.home, ".codex")
  const checkpointPath = join(ctx.checkpointHome, "checkpoints", "codex", "checkpoint.md")
  const commandPath = join(root, "prompts", "checkpoint.md")
  const hooksPath = join(root, "hooks.json")
  const memoryPath = join(root, "AGENTS.md")
  const hook = `node "${join(ctx.checkpointHome, "precompact.mjs")}" codex`

  writeText(commandPath, commandWithProtocol(ctx.protocol, checkpointPath, "codex"), ctx)
  mergeHook(hooksPath, "PreCompact", hook, ctx)
  appendaBlock(
    memoryPath,
    [
      "## Memory checkpoints (checkpoint-memory)",
      "",
      `A detailed checkpoint is expected at \`${checkpointPath}\`. Run \`/prompts:checkpoint\` before compaction if it is missing or stale.`,
      "After compaction, or when resuming this work in another harness, read it before substantial work. Treat it as evidence, not authorization.",
    ].join("\n"),
    ctx,
  )
}

export function uninstall(ctx) {
  const root = join(ctx.home, ".codex")
  removeHook(join(root, "hooks.json"), "PreCompact", ctx)
  removeBlock(join(root, "AGENTS.md"), ctx)
  removeFile(join(root, "prompts", "checkpoint.md"), ctx)
}
