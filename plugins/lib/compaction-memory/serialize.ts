const MAX_TOOL_OUTPUT = 8_000
const MAX_TOOL_INPUT = 2_000
const MAX_TEXT = 40_000

export interface SerializedTranscript {
  text: string
  messageCount: number
}

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n...[truncated ${value.length - limit} chars]`
}

function json(value: unknown, limit: number): string {
  if (value === undefined || value === null) return ""
  try {
    return clip(JSON.stringify(value), limit)
  } catch {
    return clip(String(value), limit)
  }
}

function partsOf(message: any): any[] {
  if (Array.isArray(message?.content)) return message.content
  if (Array.isArray(message?.parts)) return message.parts
  if (typeof message?.text === "string") return [{ type: "text", text: message.text }]
  return []
}

function renderPart(part: any): string {
  if (!part || typeof part !== "object") return ""
  const type = part.type
  if (type === "text" || type === "input-text") {
    const text = String(part.text ?? "")
    return text ? clip(text, MAX_TEXT) : ""
  }
  if (type === "reasoning") {
    const text = String(part.text ?? part.reasoning ?? "")
    return text ? `[reasoning] ${clip(text, 4_000)}` : ""
  }
  if (type === "tool-call") {
    const name = part.toolName ?? part.name ?? part.tool ?? "tool"
    const input = json(part.input ?? part.args, MAX_TOOL_INPUT)
    return `[tool-call ${name}] ${input}`
  }
  if (type === "tool-result" || type === "tool") {
    const name = part.toolName ?? part.name ?? part.tool ?? "tool"
    const state = part.state ?? part
    const input = json(state?.input, MAX_TOOL_INPUT)
    const output = clip(String(state?.output ?? state?.result ?? ""), MAX_TOOL_OUTPUT)
    const status = state?.status ? ` status=${state.status}` : ""
    return `[tool ${name}${status}] ${input}${output ? `\n${output}` : ""}`
  }
  if (type === "file" || type === "image") {
    const name = part.filename ?? part.name ?? part.mime ?? type
    return `[attachment ${name}]`
  }
  return ""
}

export function serializeMessages(messages: readonly unknown[]): SerializedTranscript {
  const blocks: string[] = []
  for (const raw of messages) {
    const message = raw as any
    const role = String(message?.role ?? "unknown")
    const id = String(message?.id ?? message?.messageID ?? "")
    const time = Number(message?.time?.created ?? message?.time ?? 0)
    const header = `### ${role}${id ? ` ${id}` : ""}${time ? ` ${new Date(time).toISOString()}` : ""}`
    const body = partsOf(message)
      .map(renderPart)
      .filter(Boolean)
      .join("\n")
    blocks.push(body ? `${header}\n${body}` : header)
  }
  return { text: blocks.join("\n\n"), messageCount: messages.length }
}
