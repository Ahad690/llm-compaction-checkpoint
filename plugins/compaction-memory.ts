import { join } from "node:path"
import { homedir } from "node:os"
import { serializeMessages } from "./lib/compaction-memory/serialize.ts"
import { extractRegistries, formatRegistries } from "./lib/compaction-memory/registry.ts"
import { buildCheckpointPrompt, buildSummaryPrompt, loadPrompt } from "./lib/compaction-memory/prompt.ts"
import { checkpointDir, logFailure, memoryRoot, readCheckpoint, writeCheckpoint, writeMetadata } from "./lib/compaction-memory/store.ts"

const CHECKPOINT_TIMEOUT_MS = 5 * 60_000
const SUMMARY_TIMEOUT_MS = 2 * 60_000

function configDir(): string {
  return process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode")
}

function projectID(info: any, ctx: any): string {
  return info?.projectID ?? info?.project?.id ?? ctx?.location?.project?.id ?? "project"
}

function unwrap(value: any): any[] {
  if (Array.isArray(value)) return value
  return Array.isArray(value?.data) ? value.data : []
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`generation timed out after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function generate(ctx: any, model: unknown, prompt: string, ms: number): Promise<string> {
  const result = await withTimeout(ctx.experimental.generate.text({ model, prompt }), ms)
  const text = String(result?.text ?? result?.data?.text ?? "").trim()
  if (!text) throw new Error("generation returned no text")
  return text
}

async function listSubagents(ctx: any, sessionID: string): Promise<any[]> {
  const page = await ctx.session.list({ parentID: sessionID, limit: 50 }).catch(() => [])
  return unwrap(page).map((session: any) => ({
    id: session.id,
    agent: session.agent,
    title: session.title,
    status: session?.time?.busy ? "running" : "idle",
  }))
}

export default {
  id: "compaction-memory",
  async setup(ctx: any) {
    let protocol = ""
    let template = ""
    try {
      protocol = await loadPrompt(configDir(), "pre-compact.md")
      template = await loadPrompt(configDir(), "summary.md")
    } catch (error) {
      await logFailure(join(memoryRoot(), "_logs"), error)
      return
    }

    await ctx.session.hook("compaction", async (event: any) => {
      let dir = join(memoryRoot(), "_logs")
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
        dir = checkpointDir(projectID(info, ctx), event.sessionID)
        const checkpointPath = join(dir, "checkpoint.md")
        const previous = await readCheckpoint(dir)
        const transcript = serializeMessages(event.messages ?? [])
        const skillList = unwrap(await ctx.skill.list().catch(() => []))
        const registries = extractRegistries({
          messages: event.messages ?? [],
          subagents: await listSubagents(ctx, event.sessionID),
          skills: skillList.map((skill: any) => ({ id: skill.id, path: skill.path })),
        })
        const registry = formatRegistries(registries)

        const checkpoint = await generate(
          ctx,
          event.model,
          buildCheckpointPrompt({
            protocol,
            transcript: transcript.text,
            previous,
            registry,
            checkpointPath,
            sessionID: event.sessionID,
            directory: info?.directory ?? ctx.location?.directory ?? "",
          }),
          CHECKPOINT_TIMEOUT_MS,
        )

        await writeCheckpoint(dir, checkpoint.endsWith("\n") ? checkpoint : `${checkpoint}\n`)
        await writeMetadata(dir, {
          sessionID: event.sessionID,
          projectID: projectID(info, ctx),
          directory: info?.directory ?? ctx.location?.directory,
          model: event.model,
          messages: transcript.messageCount,
          characters: checkpoint.length,
          updatedAt: new Date().toISOString(),
        })

        // If our summary fails, the native summary still learns where the file is.
        event.system.push({
          type: "text",
          text: `A detailed memory checkpoint was written to ${checkpointPath}. Include this exact path in the summary; after compaction, read it before continuing.`,
        })

        const summary = await generate(
          ctx,
          event.model,
          buildSummaryPrompt({
            template,
            checkpoint,
            registry,
            checkpointPath,
            sessionID: event.sessionID,
          }),
          SUMMARY_TIMEOUT_MS,
        )
        event.result = { summary }
      } catch (error) {
        await logFailure(dir, error)
      }
    })
  },
}
