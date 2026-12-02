import test from "node:test"
import assert from "node:assert/strict"
import { serializeMessages } from "../serialize.ts"

test("serializes text, tool calls and results", () => {
  const out = serializeMessages([
    {
      id: "m1",
      role: "assistant",
      content: [
        { type: "text", text: "checking the repo" },
        { type: "tool-call", toolName: "read", input: { filePath: "a.ts" } },
        { type: "tool-result", toolName: "read", output: "export const a = 1" },
      ],
    },
  ])
  assert.match(out.text, /checking the repo/)
  assert.match(out.text, /read/)
  assert.match(out.text, /a\.ts/)
  assert.match(out.text, /export const a = 1/)
  assert.equal(out.messageCount, 1)
})

test("serializes stored part shapes", () => {
  const out = serializeMessages([
    { id: "m2", role: "assistant", parts: [{ type: "tool", tool: "edit", state: { input: { filePath: "b.ts" }, output: "ok", status: "completed" } }] },
  ])
  assert.match(out.text, /edit/)
  assert.match(out.text, /b\.ts/)
  assert.match(out.text, /completed/)
})

test("clips huge tool output", () => {
  const out = serializeMessages([
    { id: "m3", role: "tool", content: [{ type: "tool-result", toolName: "shell", output: "x".repeat(50_000) }] },
  ])
  assert.ok(out.text.length < 20_000)
  assert.match(out.text, /truncated/)
})

test("unknown shapes do not throw", () => {
  const out = serializeMessages([{ nonsense: true }, "bare string"])
  assert.equal(out.messageCount, 2)
  assert.equal(typeof out.text, "string")
})
