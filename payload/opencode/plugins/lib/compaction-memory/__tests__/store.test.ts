import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { checkpointDir, checkpointFileName, memoryRoot, nextCheckpointPath, readCheckpoint, writeCheckpoint, writeLatestCheckpoint, writeMetadata } from "../store.ts"

test("checkpoint names end with the full head commit and an ISO timestamp", () => {
  const head = "318981a9639d8f4480c766a69a8a02de1238ef00"
  const name = checkpointFileName(head, new Date("2026-12-10T09:15:00.123Z"))
  assert.equal(name, "checkpoint_318981a9639d8f4480c766a69a8a02de1238ef00_20261210T091500.123Z.md")
  assert.equal(checkpointFileName("", new Date("2026-12-10T09:15:00.123Z")), "checkpoint_nohead_20261210T091500.123Z.md")
})

test("writes create immutable files and never prune earlier checkpoints", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  for (let i = 0; i < 25; i++) {
    const now = new Date(Date.UTC(2026, 11, 10, 9, 15, i))
    const path = await nextCheckpointPath(dir, "abc1234", now)
    await writeCheckpoint(path, `# checkpoint ${i}`)
  }
  assert.match(await readCheckpoint(dir), /# checkpoint 24/)
  assert.equal((await readdir(dir)).filter((name) => /^checkpoint.*\.md$/.test(name)).length, 25)
})

test("reads the newest checkpoint whether it is versioned or legacy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  const legacy = join(dir, "checkpoint.md")
  await writeFile(legacy, "# legacy")
  await utimes(legacy, new Date("2026-12-09T00:00:00Z"), new Date("2026-12-09T00:00:00Z"))

  const versioned = await nextCheckpointPath(dir, "abc1234", new Date("2026-12-10T00:00:00Z"))
  await writeCheckpoint(versioned, "# versioned")
  assert.match(await readCheckpoint(dir), /# versioned/)

  const newer = await nextCheckpointPath(dir, "def5678", new Date("2026-12-11T00:00:00Z"))
  await writeCheckpoint(newer, "# newer")
  assert.match(await readCheckpoint(dir), /# newer/)
})

test("a repeated name gets a suffix instead of overwriting the earlier file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  const now = new Date("2026-12-10T09:15:00.123Z")
  const first = await nextCheckpointPath(dir, "abc1234", now)
  await writeCheckpoint(first, "# first")
  const second = await nextCheckpointPath(dir, "abc1234", now)
  assert.notEqual(second, first)
  await writeCheckpoint(second, "# second")
  assert.equal(await readFile(first, "utf8"), "# first")
})

test("the latest snapshot is replaced atomically on every checkpoint", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  const first = await nextCheckpointPath(dir, "abc1234", new Date("2026-12-10T00:00:00Z"))
  await writeCheckpoint(first, "# first")
  await writeLatestCheckpoint(dir, "# first")
  assert.equal(await readFile(join(dir, "checkpoint.md"), "utf8"), "# first")

  const second = await nextCheckpointPath(dir, "abc1234", new Date("2026-12-10T01:00:00Z"))
  await writeCheckpoint(second, "# second")
  await writeLatestCheckpoint(dir, "# second")
  assert.equal(await readFile(join(dir, "checkpoint.md"), "utf8"), "# second")
  assert.equal(await readFile(first, "utf8"), "# first")
  assert.equal(await readFile(second, "utf8"), "# second")
  assert.match(await readCheckpoint(dir), /# second/)
})

test("archives a legacy snapshot that has no versioned copy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  await writeFile(join(dir, "checkpoint.md"), "# legacy")
  await writeLatestCheckpoint(dir, "# new")
  assert.equal(await readFile(join(dir, "checkpoint.md"), "utf8"), "# new")
  const history = await readdir(join(dir, "history"))
  assert.equal(history.length, 1)
  assert.equal(await readFile(join(dir, "history", history[0]), "utf8"), "# legacy")
})

test("metadata is written atomically", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  await writeMetadata(dir, { sessionID: "ses_1", messages: 10 })
  assert.equal(JSON.parse(await readFile(join(dir, "metadata.json"), "utf8")).sessionID, "ses_1")
})

test("project and session ids cannot escape the memory root", () => {
  const dir = checkpointDir("../../evil", "ses_1/../../x")
  const rel = relative(memoryRoot(), dir)
  assert.ok(!rel.startsWith(".."))
  assert.ok(!isAbsolute(rel))
})
