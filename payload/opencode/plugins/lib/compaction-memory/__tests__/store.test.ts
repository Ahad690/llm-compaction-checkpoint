import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { checkpointDir, memoryRoot, readCheckpoint, writeCheckpoint, writeMetadata } from "../store.ts"

test("checkpoint write keeps the latest and caps history at 20", async () => {
  const dir = await mkdtemp(join(tmpdir(), "compaction-memory-"))
  for (let i = 0; i < 25; i++) await writeCheckpoint(dir, `# checkpoint ${i}`)
  assert.match(await readCheckpoint(dir), /# checkpoint 24/)
  assert.equal((await readdir(join(dir, "history"))).length, 20)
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
