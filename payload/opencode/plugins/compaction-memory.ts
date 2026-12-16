import { execFile } from "node:child_process"
import { join } from "node:path"
import { homedir } from "node:os"
import { serializeMessages } from "./lib/compaction-memory/serialize.ts"
import { extractRegistries, formatRegistries } from "./lib/compaction-memory/registry.ts"
import { buildCheckpointPrompt, buildSummaryPrompt, loadPrompt } from "./lib/compaction-memory/prompt.ts"
import { buildRecoveryBlock } from "./lib/compaction-memory/recovery.ts"
import { checkpointDir, latestCheckpointPath, logFailure, memoryRoot, nextCheckpointPath, readCheckpoint, writeCheckpoint, writeLatestCheckpoint, writeMetadata } from "./lib/compaction-memory/store.ts"
import { snapshotBanner, stripSnapshotBanner } from "./lib/compaction-memory/snapshot.ts"

const CHECKPOINT_TIMEOUT_MS = 15 * 60_000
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

function compactionMessageId(messages: any): string {
  if (!Array.isArray(messages)) return ""
  for (const message of messages) {
    const info = message?.info ?? message
    const type = info?.type ?? info?.role ?? message?.type ?? message?.role
    if (type === "compaction" || type === "compaction_summary") {
      return String(info?.id ?? message?.id ?? "compaction")
    }
  }
  return ""
}

async function putRecoveryInstruction(ctx: any, dir: string, sessionID: string, block: string): Promise<void> {
  try {
    await ctx.session.instructions.entry.put({
      sessionID,
      key: "checkpoint-memory",
      value: block,
    })
  } catch (error) {
    await logFailure(dir, error)
  }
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

async function gitHead(directory: string): Promise<string> {
  if (!directory) return "nohead"
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", directory, "rev-parse", "HEAD"],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error ? "nohead" : String(stdout).trim() || "nohead"),
    )
  })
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

async function writeSessionCheckpoint(
  ctx: any,
  input: { sessionID: string; model: unknown; messages: readonly unknown[]; protocol: string },
): Promise<{ dir: string; path: string; latestPath: string; checkpoint: string; registry: string; messageCount: number; generatedAt: string }> {
  const info = await ctx.session.get({ sessionID: input.sessionID }).catch(() => undefined)
  const dir = checkpointDir(projectID(info, ctx), input.sessionID)
  const directory = info?.directory ?? ctx.location?.directory ?? ""
  const generatedAtDate = new Date()
  const generatedAt = generatedAtDate.toISOString()
  const head = await gitHead(directory)
  const checkpointPath = await nextCheckpointPath(dir, head, generatedAtDate)
  const previous = stripSnapshotBanner(await readCheckpoint(dir))
  const transcript = serializeMessages(input.messages ?? [])
  const messageCount = transcript.messageCount
  const skillList = unwrap(await ctx.skill.list().catch(() => []))
  const registries = extractRegistries({
    messages: input.messages ?? [],
    subagents: await listSubagents(ctx, input.sessionID),
    skills: skillList.map((skill: any) => ({ id: skill.id, path: skill.path })),
  })
  const registry = formatRegistries(registries)

  const checkpoint = await generate(
    ctx,
    input.model,
    buildCheckpointPrompt({
      protocol: input.protocol,
      transcript: transcript.text,
      previous,
      registry,
      checkpointPath,
      sessionID: input.sessionID,
      directory,
    }),
    CHECKPOINT_TIMEOUT_MS,
  ).catch((error) => {
    // Let the caller find the previous checkpoint even when generation fails.
    if (error && typeof error === "object") (error as any).checkpointDir = dir
    throw error
  })

  const body = snapshotBanner(generatedAt, messageCount) + (checkpoint.endsWith("\n") ? checkpoint : `${checkpoint}\n`)
  await writeCheckpoint(checkpointPath, body)
  let latestPath = join(dir, "checkpoint.md")
  try {
    await writeLatestCheckpoint(dir, body)
  } catch (error) {
    latestPath = ""
    await logFailure(dir, error)
  }
  await writeMetadata(dir, {
    sessionID: input.sessionID,
    projectID: projectID(info, ctx),
    directory,
    model: input.model,
    messages: messageCount,
    characters: checkpoint.length,
    head,
    checkpointPath,
    latestCheckpointPath: latestPath || undefined,
    generatedAt,
    updatedAt: generatedAt,
  })

  const finalLatestPath = latestPath || checkpointPath
  return { dir, path: checkpointPath, latestPath: finalLatestPath, checkpoint, registry, messageCount, generatedAt }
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

    const pendingRecovery = new Map<string, { dir: string; block: string; previousCompactionId: string }>()
    const lastCompactionId = new Map<string, string>()

    await ctx.session.hook("context", async (event: any) => {
      try {
        const currentId = compactionMessageId(event.messages)
        if (currentId) lastCompactionId.set(event.sessionID, currentId)
        const pending = pendingRecovery.get(event.sessionID)
        if (!pending) return
        if (!currentId || currentId === pending.previousCompactionId) return
        pendingRecovery.delete(event.sessionID)
        event.system.push({ type: "text", text: pending.block })
        await putRecoveryInstruction(ctx, pending.dir, event.sessionID, pending.block)
      } catch (error) {
        await logFailure(join(memoryRoot(), "_logs"), error)
      }
    })

    await ctx.command.transform((editor: any) => {
      editor.add({
        name: "checkpoint",
        description: "Write a detailed memory checkpoint for this session without compacting",
        execute: async ({ sessionID }: any) => {
          let dir = join(memoryRoot(), "_logs")
          try {
            const info = await ctx.session.get({ sessionID })
            const messages = await ctx.session.context({ sessionID })
            const result = await writeSessionCheckpoint(ctx, {
              sessionID,
              model: info?.model,
              messages,
              protocol,
            })
            dir = result.dir
            await putRecoveryInstruction(
              ctx,
              result.dir,
              sessionID,
              buildRecoveryBlock(result.latestPath, result.checkpoint),
            )
            await ctx.session
              .synthetic({
                sessionID,
                text: `Memory checkpoint written to ${result.path} (${result.checkpoint.length} chars, ${result.messageCount} messages, generated ${result.generatedAt}). It is a snapshot; later work is not included. No compaction was performed.`,
              })
              .catch(() => {})
          } catch (error) {
            const failureDir = typeof (error as any)?.checkpointDir === "string" ? (error as any).checkpointDir : dir
            await logFailure(failureDir, error)
            await ctx.session
              .synthetic({ sessionID, text: `Checkpoint failed: ${String(error)}` })
              .catch(() => {})
          }
        },
      })
    })

    await ctx.session.hook("compaction", async (event: any) => {
      let dir = join(memoryRoot(), "_logs")
      try {
        let previousCompactionId = lastCompactionId.get(event.sessionID)
        if (previousCompactionId === undefined) {
          try {
            const active = await ctx.session.context({ sessionID: event.sessionID })
            previousCompactionId = compactionMessageId(unwrap(active))
            lastCompactionId.set(event.sessionID, previousCompactionId)
          } catch {
            previousCompactionId = ""
          }
        }

        const result = await writeSessionCheckpoint(ctx, {
          sessionID: event.sessionID,
          model: event.model,
          messages: event.messages ?? [],
          protocol,
        })
        dir = result.dir
        pendingRecovery.set(event.sessionID, {
          dir: result.dir,
          block: buildRecoveryBlock(result.latestPath, result.checkpoint),
          previousCompactionId,
        })

        // If our summary fails, the native summary still learns where the file is.
        event.system.push({
          type: "text",
          text: `A detailed memory checkpoint was written to ${result.path}. It is a snapshot; work after it is not included. Include this exact path in the summary; after compaction, read it and revalidate any open items before continuing.`,
        })

        const summary = await generate(
          ctx,
          event.model,
          buildSummaryPrompt({
            template,
            checkpoint: result.checkpoint,
            registry: result.registry,
            checkpointPath: result.path,
            sessionID: event.sessionID,
          }),
          SUMMARY_TIMEOUT_MS,
        )
        event.result = { summary: snapshotBanner(result.generatedAt, result.messageCount) + summary }
      } catch (error) {
        const failureDir = typeof (error as any)?.checkpointDir === "string" ? (error as any).checkpointDir : dir
        await logFailure(failureDir, error)
        try {
          const previous = await latestCheckpointPath(failureDir)
          if (previous) {
            event.system.push({
              type: "text",
              text: `Checkpoint generation failed (${String(error)}). The previous checkpoint at ${previous} may predate this compaction; include its path in the summary and read it after compaction.`,
            })
          }
        } catch {
          // The failure path must not throw either.
        }
      }
    })
  },
}
