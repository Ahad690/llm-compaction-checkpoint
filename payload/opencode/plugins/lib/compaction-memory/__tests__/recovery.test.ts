import test from "node:test"
import assert from "node:assert/strict"
import { buildRecoveryBlock } from "../recovery.ts"

test("carries the checkpoint path and the recovery manifest", () => {
  const checkpoint = [
    "# Checkpoint",
    "",
    "## 19. Post-Compaction Recovery Manifest",
    "",
    "1. Read the ledger.",
    "2. Resume subagent `a123`.",
    "",
    "## 20. Final Checkpoint Audit",
    "- done",
  ].join("\n")
  const block = buildRecoveryBlock("C:/state/checkpoint.md", checkpoint)
  assert.match(block, /<checkpoint-memory path="C:\/state\/checkpoint\.md">/)
  assert.match(block, /Read the ledger/)
  assert.match(block, /Resume subagent `a123`/)
  assert.doesNotMatch(block, /Final Checkpoint Audit/)
})

test("falls back to a read instruction when the manifest is absent", () => {
  const block = buildRecoveryBlock("C:/state/checkpoint.md", "# Checkpoint\n\n## 1. Objective\n- ship")
  assert.match(block, /Read it before continuing/)
  assert.match(block, /<checkpoint-memory/)
})

test("caps the injected block", () => {
  const manifest = "x".repeat(12_000)
  const block = buildRecoveryBlock("C:/state/checkpoint.md", `## 19. Post-Compaction Recovery Manifest\n${manifest}\n\n## 20. Final`)
  assert.ok(block.length <= 8_100)
  assert.match(block, /truncated; read the checkpoint file/)
})
