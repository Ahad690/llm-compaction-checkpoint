const MAX_RECOVERY_CHARS = 8_000

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function extractManifest(checkpoint: string): string {
  const match = checkpoint.match(
    /^##\s*(?:19\.?|Post-Compaction Recovery Manifest)[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im,
  )
  return match?.[1]?.trim() ?? ""
}

export function buildRecoveryBlock(checkpointPath: string, checkpoint: string): string {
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
