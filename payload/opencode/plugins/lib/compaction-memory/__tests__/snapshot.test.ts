import test from "node:test"
import assert from "node:assert/strict"
import { snapshotBanner, stripSnapshotBanner } from "../snapshot.ts"

test("banner states the snapshot boundary", () => {
  const banner = snapshotBanner("2026-12-07T06:00:00Z", 42)
  assert.match(banner, /checkpoint-memory:snapshot/)
  assert.match(banner, /Snapshot, not live state/)
  assert.match(banner, /42 messages/)
  assert.match(banner, /100,000 tokens/)
  assert.match(banner, /Revalidate/)
})

test("strip removes only the banner and preserves the checkpoint", () => {
  const body = "# Checkpoint\n\n## Working State\n- done"
  assert.equal(stripSnapshotBanner(snapshotBanner("2026-12-07T06:00:00Z", 1) + body), body)
  assert.equal(stripSnapshotBanner(body), body)
})
