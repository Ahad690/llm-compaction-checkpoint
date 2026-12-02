import test from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildInjection, loadProtocol } from "../prompt.ts"

test("injection names the path, the percentage and includes the protocol verbatim", () => {
  const text = buildInjection({ protocol: "PROTOCOL BODY", checkpointPath: "C:/state/checkpoint.md", percent: 72 })
  assert.match(text, /C:\/state\/checkpoint\.md/)
  assert.match(text, /72%/)
  assert.match(text, /PROTOCOL BODY/)
  assert.match(text, /write tool/i)
  assert.match(text, /CHECKPOINT SAVED/)
})

test("injection tells the agent to continue after saving", () => {
  const text = buildInjection({ protocol: "P", checkpointPath: "C:/x.md", percent: 73 })
  assert.match(text, /continue the current task/i)
})

test("loadProtocol rejects a missing or tiny protocol", async () => {
  await assert.rejects(() => loadProtocol("C:/definitely/not/a/real/dir"))
  const dir = await mkdtemp(join(tmpdir(), "protocol-"))
  await mkdir(join(dir, "prompts"))
  await writeFile(join(dir, "prompts", "pre-compact.md"), "too short")
  await assert.rejects(() => loadProtocol(dir))
})
