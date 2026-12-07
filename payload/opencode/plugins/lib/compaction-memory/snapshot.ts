export function snapshotBanner(generatedAt: string, messageCount: number): string {
  return [
    "<!-- checkpoint-memory:snapshot -->",
    `> **Snapshot, not live state.** Generated ${generatedAt} from ${messageCount} messages (merged with any previous checkpoint).`,
    "> Work after this point — including up to ~100,000 tokens before compaction — is not in this file.",
    '> Revalidate "still open" and "current state" items against git, pull requests/CI, deployments, and live checks before acting.',
    "",
    "",
  ].join("\n")
}

export function stripSnapshotBanner(text: string): string {
  return text.replace(/^<!-- checkpoint-memory:snapshot -->\n(?:>.*\n)+\n*/, "")
}
