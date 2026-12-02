import test from "node:test"
import assert from "node:assert/strict"
import { extractRegistries } from "../registry.ts"

test("collects subagents from the session list and the transcript without duplicates", () => {
  const messages = [{ role: "assistant", content: [{ type: "tool-result", toolName: "subagent", output: "sessionID=ses_abc123def456" }] }]
  const result = extractRegistries({
    messages,
    subagents: [
      { id: "ses_child001", agent: "explore", title: "Find routes", status: "running" },
      { id: "ses_abc123def456", agent: "general", title: "Bulk edit", status: "idle" },
    ],
  })
  assert.deepEqual(result.subagents.map((s) => s.id).sort(), ["ses_abc123def456", "ses_child001"])
  assert.equal(result.subagents.find((s) => s.id === "ses_child001")?.agent, "explore")
})

test("collects skills with resolved paths from tool calls", () => {
  const messages = [
    { role: "assistant", parts: [{ type: "tool", tool: "skill", state: { input: { id: "writing-plans" }, output: "loaded" } }] },
    { role: "assistant", content: [{ type: "tool-call", toolName: "skill", input: { id: "systematic-debugging" } }] },
  ]
  const result = extractRegistries({
    messages,
    skills: [
      { id: "writing-plans", path: "C:/skills/writing-plans/SKILL.md" },
      { id: "systematic-debugging", path: "C:/skills/systematic-debugging/SKILL.md" },
    ],
  })
  assert.deepEqual(result.skills.map((s) => s.id).sort(), ["systematic-debugging", "writing-plans"])
  assert.match(result.skills.find((s) => s.id === "writing-plans")?.path ?? "", /SKILL\.md$/)
})

test("collects files and errors", () => {
  const messages = [
    { role: "assistant", content: [{ type: "tool-call", toolName: "edit", input: { filePath: "C:/repo/a.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", toolName: "shell", output: "Error: command failed", status: "error" }] },
  ]
  const result = extractRegistries({ messages })
  assert.ok(result.files.includes("C:/repo/a.ts"))
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /command failed/)
})

test("empty input is safe", () => {
  const result = extractRegistries({ messages: [] })
  assert.deepEqual(result, { subagents: [], skills: [], files: [], errors: [] })
})
