import test from "node:test";
import assert from "node:assert/strict";
import {appendFile, mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {StateStore} from "../../src/state/store.js";
import {revisionOf} from "../../src/core/revision.js";

async function withStore(run: (store: StateStore) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-store-"));
  try {
    await run(new StateStore(root));
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

test("deduplicates snapshots by revision", async () => {
  await withStore(async (store) => {
    const a = await store.saveSnapshot({a: 1}, {label: "before", tool: "test", parentRevision: null});
    const b = await store.saveSnapshot({a: 1}, {label: "again", tool: "test", parentRevision: null});
    assert.equal(a.id, b.id);
    assert.equal((await store.listSnapshots()).length, 1);
  });
});

test("writes current atomically and reads it back", async () => {
  await withStore(async (store) => {
    const revision = await store.writeCurrent({hello: "world"});
    assert.equal(revision, revisionOf({hello: "world"}));
    assert.deepEqual(await store.readCurrent(), {hello: "world"});
  });
});

test("reads a snapshot by id", async () => {
  await withStore(async (store) => {
    const meta = await store.saveSnapshot({answer: 42}, {label: "snap", tool: "test", parentRevision: null});
    assert.deepEqual(await store.readSnapshot(meta.id), {answer: 42});
  });
});

test("skips a truncated index line instead of failing the store", async () => {
  await withStore(async (store) => {
    await store.saveSnapshot({a: 1}, {label: "first", tool: "test", parentRevision: null});
    await appendFile(path.join(store.root, "state", "snapshots", "index.jsonl"), "{truncated\n");
    await store.saveSnapshot({a: 2}, {label: "second", tool: "test", parentRevision: null});
    const snapshots = await store.listSnapshots();
    assert.equal(snapshots.length, 2);
    assert.equal(snapshots[0]?.label, "second");
  });
});

test("re-saving an existing revision moves it to the front so retention keeps it", async () => {
  await withStore(async (store) => {
    const first = await store.saveSnapshot({i: 0}, {label: "first", tool: "test", parentRevision: null});
    for (let i = 1; i < 200; i++) {
      await store.saveSnapshot({i}, {label: `snap-${i}`, tool: "test", parentRevision: null});
    }
    // The first snapshot is now the oldest index entry.
    await store.saveSnapshot({i: 0}, {label: "re-saved", tool: "test", parentRevision: null});
    assert.equal((await store.listSnapshots())[0]?.id, first.id);

    await store.saveSnapshot({i: 200}, {label: "newest", tool: "test", parentRevision: null});
    assert.ok((await store.listSnapshots()).some((snapshot) => snapshot.id === first.id));
    assert.deepEqual(await store.readSnapshot(first.id), {i: 0});
  });
});

test("retains at most 200 snapshots", async () => {
  await withStore(async (store) => {
    let firstRevision = "";
    for (let i = 0; i < 201; i++) {
      const state = {i};
      if (i === 0) firstRevision = revisionOf(state);
      await store.saveSnapshot(state, {label: `snap-${i}`, tool: "test", parentRevision: null});
    }
    const snapshots = await store.listSnapshots();
    assert.equal(snapshots.length, 200);
    assert.equal(snapshots.some((snapshot) => snapshot.revision === firstRevision), false);
  });
});
