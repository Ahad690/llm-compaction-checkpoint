import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { checkpointDir, hasCheckpoint, isCheckpointNewerThan, memoryRoot, readState, writeState } from "../store.ts"

test("state round-trips", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  await writeState(dir, { lastFiredAt: 123, checkpointPath: join(dir, "checkpoint.md") })
  const state = await readState(dir)
  assert.equal(state.lastFiredAt, 123)
  assert.match(state.checkpointPath ?? "", /checkpoint\.md$/)
})

test("missing state is empty and missing checkpoint is not newer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  assert.deepEqual(await readState(dir), {})
  assert.equal(await isCheckpointNewerThan(dir, 1), false)
})

test("a checkpoint written after the fire time is newer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  await writeFile(join(dir, "checkpoint.md"), "x".repeat(2_000))
  assert.equal(await isCheckpointNewerThan(dir, Date.now() - 60_000), true)
  assert.equal(await isCheckpointNewerThan(dir, Date.now() + 60_000), false)
})

test("a truncated checkpoint does not count as written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  await writeFile(join(dir, "checkpoint.md"), "# tiny")
  assert.equal(await isCheckpointNewerThan(dir, Date.now() - 60_000), false)
})

test("a corrupt state file does not disable the hook", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  await writeFile(join(dir, "state.json"), "{not json")
  assert.deepEqual(await readState(dir), {})
})

test("hasCheckpoint requires a real file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-checkpoint-"))
  assert.equal(await hasCheckpoint(dir), false)
  await writeFile(join(dir, "checkpoint.md"), "x".repeat(2_000))
  assert.equal(await hasCheckpoint(dir), true)
})

test("project and session ids cannot escape the memory root", () => {
  const dir = checkpointDir("../../evil", "ses_1/../../x")
  const rel = relative(memoryRoot(), dir)
  assert.ok(!rel.startsWith(".."))
  assert.ok(!isAbsolute(rel))
})

