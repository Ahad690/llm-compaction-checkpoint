import { readFile } from "node:fs/promises"
import { join } from "node:path"

const MIN_PROMPT_CHARACTERS = 500

export async function loadPrompt(configDir: string, file: string): Promise<string> {
  const path = join(configDir, "prompts", file)
  const text = await readFile(path, "utf8")
  if (text.trim().length < MIN_PROMPT_CHARACTERS) {
    throw new Error(`Prompt at ${path} is too short`)
  }
  return text
}

export function buildCheckpointPrompt(input: {
  protocol: string
  transcript: string
  previous: string
  registry: string
  checkpointPath: string
  sessionID: string
  directory: string
}): string {
  return [
    "<checkpoint-protocol>",
    input.protocol,
    "</checkpoint-protocol>",
    "",
    "---",
    "",
    "## Session",
    `- Session ID: ${input.sessionID}`,
    `- Working directory: ${input.directory}`,
    `- Checkpoint path: ${input.checkpointPath}`,
    "",
    "## Previous checkpoint",
    "Merge this with the transcript. Newer verified evidence wins; keep unresolved work and exact identifiers.",
    "<previous-checkpoint>",
    input.previous || "No previous checkpoint.",
    "</previous-checkpoint>",
    "",
    "## Deterministic registry (copy every identifier verbatim)",
    input.registry || "(none)",
    "",
    "## Full transcript being compacted",
    "<transcript>",
    input.transcript,
    "</transcript>",
    "",
    "Return only the checkpoint Markdown, following the protocol. Do not include a preamble or commentary.",
  ].join("\n")
}

export function buildSummaryPrompt(input: {
  template: string
  checkpoint: string
  registry: string
  checkpointPath: string
  sessionID: string
}): string {
  return [
    "<summary-template>",
    input.template,
    "</summary-template>",
    "",
    "---",
    "",
    `Session: ${input.sessionID}`,
    `Checkpoint path: ${input.checkpointPath}`,
    "",
    "## Deterministic registry (copy every identifier verbatim)",
    input.registry || "(none)",
    "",
    "## Detailed checkpoint to summarize",
    "<checkpoint>",
    input.checkpoint,
    "</checkpoint>",
    "",
    "Return only the summary in the requested format. Do not include a preamble or commentary.",
  ].join("\n")
}
