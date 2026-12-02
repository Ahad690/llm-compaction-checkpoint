import test from "node:test"
import assert from "node:assert/strict"
import { buildCheckpointPrompt, buildSummaryPrompt, loadPrompt } from "../prompt.ts"

test("checkpoint prompt carries the protocol, transcript, previous memory and registry", () => {
  const prompt = buildCheckpointPrompt({
    protocol: "PROTOCOL BODY",
    transcript: "TRANSCRIPT BODY",
    previous: "OLD MEMORY",
    registry: "REGISTRY BODY",
    checkpointPath: "C:/state/checkpoint.md",
    sessionID: "ses_1",
    directory: "C:/repo",
  })
  assert.match(prompt, /PROTOCOL BODY/)
  assert.match(prompt, /TRANSCRIPT BODY/)
  assert.match(prompt, /OLD MEMORY/)
  assert.match(prompt, /REGISTRY BODY/)
  assert.match(prompt, /C:\/state\/checkpoint\.md/)
})

test("summary prompt carries the native headings, checkpoint content and path", () => {
  const prompt = buildSummaryPrompt({
    template: "## Objective\n## Next Move\n- Copy every ID verbatim",
    checkpoint: "CHECKPOINT BODY",
    registry: "REGISTRY BODY",
    checkpointPath: "C:/state/checkpoint.md",
    sessionID: "ses_1",
  })
  assert.match(prompt, /## Objective/)
  assert.match(prompt, /## Next Move/)
  assert.match(prompt, /CHECKPOINT BODY/)
  assert.match(prompt, /REGISTRY BODY/)
  assert.match(prompt, /C:\/state\/checkpoint\.md/)
  assert.match(prompt, /Copy every ID verbatim/i)
})

test("loadPrompt rejects a missing or tiny file", async () => {
  await assert.rejects(() => loadPrompt("C:/definitely/not/real", "summary.md"))
})
