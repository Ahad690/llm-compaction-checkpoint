import { readFile } from "node:fs/promises"
import { join } from "node:path"

const MIN_PROTOCOL_CHARACTERS = 1_000

export function buildInjection(input: { protocol: string; checkpointPath: string; percent: number }): string {
  return [
    "## Automatic context checkpoint (before compaction)",
    `This session is at about ${input.percent}% of its context window. Before doing anything else, write the complete memory checkpoint to:`,
    "",
    `\`${input.checkpointPath}\``,
    "",
    "Use your write tool. Create parent directories if needed. Follow the protocol below exactly.",
    "When the file is written, reply `CHECKPOINT SAVED` and continue the current task.",
    "",
    "<pre-compact-protocol>",
    input.protocol,
    "</pre-compact-protocol>",
  ].join("\n")
}

export async function loadProtocol(configDir: string): Promise<string> {
  const path = join(configDir, "prompts", "pre-compact.md")
  const text = await readFile(path, "utf8")
  if (text.trim().length < MIN_PROTOCOL_CHARACTERS) {
    throw new Error(`Protocol at ${path} is too short to be the checkpoint prompt`)
  }
  return text
}
