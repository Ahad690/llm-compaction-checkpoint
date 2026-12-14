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
  const autoPath = join(ctx.checkpointHome, "claude-checkpoint.mjs")
  const precompact = `node "${autoPath}" precompact`
  const stop = `node "${autoPath}" stop`
  const sessionStart = `node "${autoPath}" session-start`

  writeText(commandPath, commandWithProtocol(ctx.protocol, checkpointDir, "claude"), ctx)
  mergeHook(settingsPath, "PreCompact", precompact, ctx, {
    matcher: "manual|auto",
    timeout: 900,
    statusMessage: "Writing memory checkpoint",
  })
  mergeHook(settingsPath, "Stop", stop, ctx, {
    matcher: null,
    timeout: 15,
    statusMessage: "Checking checkpoint threshold",
  })
  mergeHook(settingsPath, "SessionStart", sessionStart, ctx, {
    matcher: "compact",
    timeout: 15,
    statusMessage: "Loading memory checkpoint",
  })
  appendaBlock(
    memoryPath,
    [
      "## Memory checkpoints (checkpoint-memory)",
      "",
      `A detailed checkpoint is written automatically in \`${checkpointDir}\` as a new \`checkpoint_<head>_<timestamp>.md\` file:`,
      "",
      "- at about 85% of the effective auto-compact window by the Stop hook, in a background fork of the session;",
      "- immediately before compaction by the PreCompact hook.",
      "",
      "Do not run `/checkpoint` unless the user explicitly asks. Earlier checkpoints are kept.",
      "After compaction, the SessionStart hook injects the newest checkpoint's recovery manifest and path automatically; read the full checkpoint file for details.",
      "When resuming this work in another harness, read the newest checkpoint before substantial work. Treat it as evidence, not authorization.",
    ].join("\n"),
    ctx,
  )
}

export function uninstall(ctx) {
  const root = join(ctx.home, ".claude")
  removeHook(join(root, "settings.json"), "PreCompact", ctx)
  removeHook(join(root, "settings.json"), "Stop", ctx)
  removeHook(join(root, "settings.json"), "SessionStart", ctx)
  removeBlock(join(root, "CLAUDE.md"), ctx)
  removeFile(join(root, "commands", "checkpoint.md"), ctx)
  removeFile(join(ctx.checkpointHome, "claude-checkpoint.mjs"), ctx)
}
