import { join } from "node:path"
import { homedir } from "node:os"
import {
  contextLimit,
  estimateTokens,
  normalizeCooldown,
  normalizeRatio,
  shouldFire,
} from "./lib/auto-checkpoint/state.ts"
import { buildInjection, loadProtocol } from "./lib/auto-checkpoint/prompt.ts"
import {
  checkpointDir,
  hasCheckpoint,
  isCheckpointNewerThan,
  logFailure,
  memoryRoot,
  readState,
  writeState,
} from "./lib/auto-checkpoint/store.ts"

const REMINDER_WINDOW_MS = 10 * 60_000
const MAX_REMINDERS = 3

function configDir(): string {
  return process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode")
}

function projectID(info: any, ctx: any): string {
  return info?.projectID ?? info?.project?.id ?? ctx?.location?.project?.id ?? "project"
}

export default {
  id: "auto-checkpoint",
  async setup(ctx: any) {
    let protocol = ""
    try {
      protocol = await loadProtocol(configDir())
    } catch (error) {
      await logFailure(join(memoryRoot(), "_logs"), error)
    }

    const ratio = normalizeRatio(process.env.AUTO_CHECKPOINT_RATIO ?? ctx.options?.thresholdRatio)
    const cooldownMs = normalizeCooldown(ctx.options?.cooldownMs)
    const models = await ctx.model.list().catch(() => [])
    const pending = new Map<string, { firedAt: number; reminders: number }>()

    await ctx.session.hook("context", async (event: any) => {
      let dir = join(memoryRoot(), "_logs")
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
        dir = checkpointDir(projectID(info, ctx), event.sessionID)
        const state = await readState(dir)
        const now = Date.now()

        // After compaction the summary may drop the path; say it once, cheaply.
        if (
          state.lastCompactionAt &&
          now - state.lastCompactionAt < REMINDER_WINDOW_MS &&
          state.lastRestoredAt !== state.lastCompactionAt &&
          (await hasCheckpoint(dir))
        ) {
          const path = join(dir, "checkpoint.md")
          await writeState(dir, { ...state, lastRestoredAt: state.lastCompactionAt })
          event.system.push({
            type: "text",
            text: `Context was just compacted. Read the memory checkpoint at ${path} before continuing; it is the full record of the compacted work.`,
          })
        }

        if (!protocol) return
        const limit = contextLimit(models, event.model)
        if (!limit) return

        const tokens = estimateTokens({ messages: event.messages, system: event.system, tools: event.tools })
        const live = pending.get(event.sessionID)

        if (shouldFire({ tokens, limit, ratio, state, now, cooldownMs })) {
          const path = join(dir, "checkpoint.md")
          await writeState(dir, { ...state, lastFiredAt: now, checkpointPath: path })
          event.system.push({
            type: "text",
            text: buildInjection({ protocol, checkpointPath: path, percent: Math.round((tokens / limit) * 100) }),
          })
          pending.set(event.sessionID, { firedAt: now, reminders: 0 })
          return
        }

        if (
          live &&
          now - live.firedAt < REMINDER_WINDOW_MS &&
          live.reminders < MAX_REMINDERS &&
          !(await hasCheckpoint(dir))
        ) {
          live.reminders += 1
          event.system.push({
            type: "text",
            text: `The checkpoint at ${state.checkpointPath ?? join(dir, "checkpoint.md")} is still missing. Write it now with your write tool using the protocol you were given, then reply CHECKPOINT SAVED.`,
          })
        }
      } catch (error) {
        await logFailure(dir, error)
      }
    })

    await ctx.session.hook("compaction", async (event: any) => {
      let dir = join(memoryRoot(), "_logs")
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
        dir = checkpointDir(projectID(info, ctx), event.sessionID)
        const state = await readState(dir)
        if (state.lastFiredAt) {
          const path = join(dir, "checkpoint.md")
          const saved = await isCheckpointNewerThan(dir, state.lastFiredAt)
          event.system.push({
            type: "text",
            text: saved
              ? `Persistent memory checkpoint: ${path} (written). Include this exact path under "## Next Move" in the summary. After compaction, read it and follow the recovery protocol in AGENTS.md.`
              : `Persistent memory checkpoint was requested but not found at ${path}. Say so in the summary; do not invent memory.`,
          })
        }
        await writeState(dir, { ...state, lastCompactionAt: Date.now() })
      } catch (error) {
        await logFailure(dir, error)
      }
    })
  },
}
