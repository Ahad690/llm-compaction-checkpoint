export interface SubagentRecord {
  id: string
  agent?: string
  title?: string
  status?: string
}

export interface SkillRecord {
  id: string
  path?: string
}

export interface Registries {
  subagents: SubagentRecord[]
  skills: SkillRecord[]
  files: string[]
  errors: string[]
}

interface ToolCall {
  tool: string
  input: Record<string, unknown>
  output: string
  status?: string
}

function partsOf(message: any): any[] {
  if (Array.isArray(message?.content)) return message.content
  if (Array.isArray(message?.parts)) return message.parts
  return []
}

function collectToolCalls(messages: readonly unknown[]): ToolCall[] {
  const calls: ToolCall[] = []
  for (const raw of messages) {
    for (const part of partsOf(raw)) {
      if (!part || typeof part !== "object") continue
      const state = part.state ?? part
      const isCall = part.type === "tool-call" || part.type === "tool" || part.type === "tool-result"
      if (!isCall) continue
      const tool = String(part.toolName ?? part.name ?? part.tool ?? "tool")
      const input = (state?.input ?? part.input ?? {}) as Record<string, unknown>
      const output = String(state?.output ?? state?.result ?? part.output ?? "")
      calls.push({ tool, input, output, status: state?.status })
    }
  }
  return calls
}

export function extractRegistries(input: {
  messages: readonly unknown[]
  subagents?: readonly any[]
  skills?: readonly { id: string; path?: string }[]
}): Registries {
  const calls = collectToolCalls(input.messages)
  const raw = JSON.stringify(input.messages)

  const subagents = new Map<string, SubagentRecord>()
  for (const item of input.subagents ?? []) {
    if (!item?.id) continue
    subagents.set(String(item.id), {
      id: String(item.id),
      ...(item.agent ? { agent: String(item.agent) } : {}),
      ...(item.title ? { title: String(item.title) } : {}),
      ...(item.status ? { status: String(item.status) } : {}),
    })
  }
  for (const match of raw.matchAll(/\bses_[A-Za-z0-9]{6,}\b/g)) {
    if (!subagents.has(match[0])) subagents.set(match[0], { id: match[0] })
  }

  const skillPaths = new Map((input.skills ?? []).map((skill) => [skill.id, skill.path]))
  const skills = new Map<string, SkillRecord>()
  for (const call of calls) {
    if (!/skill/i.test(call.tool)) continue
    const id = typeof call.input.id === "string" ? call.input.id : undefined
    if (!id) continue
    skills.set(id, { id, ...(skillPaths.get(id) ? { path: skillPaths.get(id) } : {}) })
  }

  const files = new Set<string>()
  for (const call of calls) {
    for (const key of ["filePath", "file_path", "path", "directory"]) {
      const value = call.input[key]
      if (typeof value === "string" && value.length > 0) files.add(value)
    }
  }

  const errors: string[] = []
  for (const call of calls) {
    const looksLikeError = call.status === "error" || /(^|\n)(Error|Traceback|error:)/.test(call.output)
    if (looksLikeError && call.output.trim()) errors.push(call.output.trim().slice(0, 300))
  }

  return {
    subagents: [...subagents.values()].slice(0, 50),
    skills: [...skills.values()].slice(0, 50),
    files: [...files].slice(0, 100),
    errors: [...new Set(errors)].slice(0, 20),
  }
}

export function formatRegistries(registries: Registries): string {
  const blocks: string[] = []
  blocks.push(`### Subagents\n${registries.subagents.length ? registries.subagents.map(formatSubagent).join("\n") : "(none)"}`)
  blocks.push(`### Skills\n${registries.skills.length ? registries.skills.map((s) => `- ${s.id}${s.path ? ` - ${s.path}` : ""}`).join("\n") : "(none)"}`)
  blocks.push(`### Files\n${registries.files.length ? registries.files.map((f) => `- ${f}`).join("\n") : "(none)"}`)
  blocks.push(`### Errors\n${registries.errors.length ? registries.errors.map((e) => `- ${e.replace(/\n/g, " ")}`).join("\n") : "(none)"}`)
  return blocks.join("\n\n")
}

function formatSubagent(record: SubagentRecord): string {
  const details = [record.agent, record.status].filter(Boolean).join(", ")
  const head = `- ${record.id}${details ? ` (${details})` : ""}`
  return record.title ? `${head}: ${record.title}` : head
}
