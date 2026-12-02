export interface CheckpointState {
  lastFiredAt?: number
  lastCompactionAt?: number
  lastRestoredAt?: number
  checkpointPath?: string
}

export interface ShouldFireInput {
  tokens: number
  limit: number
  ratio: number
  state: CheckpointState
  now: number
  cooldownMs: number
}

const POST_COMPACTION_GRACE_MS = 60_000
const DEFAULT_RATIO = 0.72
const DEFAULT_COOLDOWN_MS = 1_800_000

export function normalizeRatio(value: unknown): number {
  const ratio = Number(value)
  return Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? ratio : DEFAULT_RATIO
}

export function normalizeCooldown(value: unknown): number {
  if (value === undefined || value === null || value === "") return DEFAULT_COOLDOWN_MS
  const cooldown = Number(value)
  return Number.isFinite(cooldown) && cooldown >= 0 ? cooldown : DEFAULT_COOLDOWN_MS
}

export function contextLimit(
  models: unknown,
  model: { id?: string; providerID?: string } | undefined,
): number | undefined {
  const list = Array.isArray(models) ? models : ((models as { data?: unknown[] })?.data ?? [])
  const match = list.find(
    (item) => (item as any)?.id === model?.id && (item as any)?.providerID === model?.providerID,
  ) as any
  const context = match?.limit?.context
  const input = match?.limit?.input
  if (typeof context === "number" && typeof input === "number") return Math.min(context, input)
  if (typeof context === "number") return context
  if (typeof input === "number") return input
  return undefined
}

export function shouldFire(input: ShouldFireInput): boolean {
  const { tokens, limit, ratio, state, now, cooldownMs } = input
  if (!Number.isFinite(tokens) || !Number.isFinite(limit) || limit <= 0) return false
  if (tokens < limit * ratio) return false
  if (now - (state.lastFiredAt ?? 0) < cooldownMs) return false
  if (now - (state.lastCompactionAt ?? 0) < POST_COMPACTION_GRACE_MS) return false
  return true
}

export function estimateTokens(value: unknown, seen = new Set<unknown>()): number {
  const characters = countCharacters(value, seen)
  return Math.floor(characters / 4)
}

function countCharacters(value: unknown, seen: Set<unknown>): number {
  if (value === null || value === undefined) return 0
  if (typeof value === "string") {
    // Inline attachments are not context tokens; counting their base64 payload would fire the hook far too early.
    if (value.startsWith("data:")) return 100
    if (value.length > 10_000 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) return 100
    return value.length
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value).length
  if (typeof value !== "object") return 0
  if (seen.has(value)) return 0
  seen.add(value)
  if (Array.isArray(value)) return value.reduce((total, item) => total + countCharacters(item, seen), 0)
  let total = 0
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    total += key.length + countCharacters(item, seen)
  }
  return total
}
