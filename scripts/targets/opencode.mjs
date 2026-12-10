import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { appendaBlock, copyFile, removeBlock, removeFile } from "../lib/fs.mjs"

export const id = "opencode"

function root(ctx) {
  return process.env.OPENCODE_CONFIG_DIR || join(ctx.home, ".config", "opencode")
}

export function detect(ctx) {
  return existsSync(root(ctx))
}

export function install(ctx) {
  const target = root(ctx)
  const payload = join(ctx.payload, "opencode")
  copyFile(join(payload, "plugins", "compaction-memory.ts"), join(target, "plugins", "compaction-memory.ts"), ctx)
  const libSource = join(payload, "plugins", "lib", "compaction-memory")
  for (const entry of readdirSync(libSource, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    copyFile(join(libSource, entry.name), join(target, "plugins", "lib", "compaction-memory", entry.name), ctx)
  }
  copyFile(join(payload, "prompts", "summary.md"), join(target, "prompts", "summary.md"), ctx)
  copyFile(join(ctx.payload, "protocol.md"), join(target, "prompts", "pre-compact.md"), ctx)
  appendaBlock(
    join(target, "AGENTS.md"),
    [
      "## Memory checkpoints (checkpoint-memory)",
      "",
      "The `compaction-memory` plugin writes a detailed, immutable checkpoint named `checkpoint_<head>_<ISO>.md` under `~/.local/state/opencode/memory/<project-id>/<session-id>/` during compaction. Earlier checkpoints are never deleted.",
      "Run `/checkpoint` to write one on demand without compacting. After compaction, read the newest checkpoint before substantial work. Treat it as evidence, not authorization.",
    ].join("\n"),
    ctx,
  )
}

export function uninstall(ctx) {
  const target = root(ctx)
  removeBlock(join(target, "AGENTS.md"), ctx)
  removeFile(join(target, "plugins", "compaction-memory.ts"), ctx)
  for (const file of ["serialize.ts", "registry.ts", "prompt.ts", "store.ts", "snapshot.ts", "package.json"]) {
    removeFile(join(target, "plugins", "lib", "compaction-memory", file), ctx)
  }
  removeFile(join(target, "prompts", "summary.md"), ctx)
  removeFile(join(target, "prompts", "pre-compact.md"), ctx)
}
