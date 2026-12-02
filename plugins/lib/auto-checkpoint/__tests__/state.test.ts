import test from "node:test"
import assert from "node:assert/strict"
import { contextLimit, estimateTokens, normalizeCooldown, normalizeRatio, shouldFire } from "../state.ts"

test("fires above the ratio and not below", () => {
  assert.equal(
    shouldFire({ tokens: 730_000, limit: 1_000_000, ratio: 0.72, state: {}, now: 10_000_000_000, cooldownMs: 1_800_000 }),
    true,
  )
  assert.equal(
    shouldFire({ tokens: 700_000, limit: 1_000_000, ratio: 0.72, state: {}, now: 10_000_000_000, cooldownMs: 1_800_000 }),
    false,
  )
})

test("respects cooldown and a recent compaction", () => {
  assert.equal(
    shouldFire({
      tokens: 900_000,
      limit: 1_000_000,
      ratio: 0.72,
      state: { lastFiredAt: 9_999_999_000 },
      now: 10_000_000_000,
      cooldownMs: 1_800_000,
    }),
    false,
  )
  assert.equal(
    shouldFire({
      tokens: 900_000,
      limit: 1_000_000,
      ratio: 0.72,
      state: { lastCompactionAt: 9_999_999_000 },
      now: 10_000_000_000,
      cooldownMs: 0,
    }),
    false,
  )
})

test("estimateTokens is monotonic in content size", () => {
  assert.ok(estimateTokens([{ content: "x".repeat(4000) }]) >= 1000)
  assert.ok(estimateTokens([{ content: "x".repeat(8000) }]) > estimateTokens([{ content: "x".repeat(4000) }]))
})

test("reads model limits from the wrapped list response and takes the smaller bound", () => {
  const models = {
    location: {},
    data: [
      { id: "m", providerID: "p", limit: { context: 1_000_000, input: 800_000 } },
      { id: "n", providerID: "p", limit: { context: 200_000 } },
    ],
  }
  assert.equal(contextLimit(models, { id: "m", providerID: "p" }), 800_000)
  assert.equal(contextLimit(models, { id: "n", providerID: "p" }), 200_000)
  assert.equal(contextLimit(models, { id: "other", providerID: "p" }), undefined)
  assert.equal(contextLimit([], { id: "m", providerID: "p" }), undefined)
})

test("invalid ratios and cooldowns fall back to safe defaults", () => {
  assert.equal(normalizeRatio(""), 0.72)
  assert.equal(normalizeRatio("abc"), 0.72)
  assert.equal(normalizeRatio("0"), 0.72)
  assert.equal(normalizeRatio("1.2"), 0.72)
  assert.equal(normalizeRatio("0.8"), 0.8)
  assert.equal(normalizeCooldown("abc"), 1_800_000)
  assert.equal(normalizeCooldown("-1"), 1_800_000)
  assert.equal(normalizeCooldown("60000"), 60_000)
})

test("inline images do not inflate the token estimate", () => {
  const image = { type: "image", url: "data:image/png;base64," + "A".repeat(2_000_000) }
  assert.ok(estimateTokens([image]) < 1_000)
})

test("raw base64 blobs are capped even without a data: prefix", () => {
  const blob = "A".repeat(2_000_000)
  assert.ok(estimateTokens([{ source: { data: blob } }]) < 1_000)
})




