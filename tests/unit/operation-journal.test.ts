import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {OperationJournal} from "../../src/state/operationJournal.js";

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-operations-"));
  try {
    await fn(root);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

test("OperationJournal replays an idempotency key and blocks an open operation", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const first = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-1",
      idempotencyKey: "key-1",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    assert.equal(first.record.phase, "prepared");
    await journal.complete(first.record.opId, {ok: true}, "sha256:b");
    assert.deepEqual(await journal.listOpen(), []);

    const replay = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-1",
      idempotencyKey: "key-1",
      expectedRevision: "sha256:a",
      preRevision: "sha256:b",
    });
    assert.deepEqual(replay.cachedResult, {ok: true});

    await assert.rejects(
      () => journal.begin({
        tool: "fb_edit_rules",
        requestHash: "req-2",
        idempotencyKey: "key-1",
        expectedRevision: "sha256:a",
        preRevision: "sha256:b",
      }),
      /IDEMPOTENCY_KEY_REUSED/,
    );

    const open = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-3",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await assert.rejects(
      () => journal.begin({
        tool: "fb_edit_rules",
        requestHash: "req-4",
        expectedRevision: "sha256:b",
        preRevision: "sha256:b",
      }),
      /RECOVERY_REQUIRED/,
    );
    await journal.reconcile("sha256:a");
    assert.deepEqual(await journal.listOpen(), []);
    const recent = await journal.listRecent(10);
    assert.ok(recent.some((record) => record.opId === open.record.opId && record.phase === "rolled_back"));
  });
});

test("OperationJournal reconciles an applied checkpoint after restart", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-applied",
      idempotencyKey: "key-applied",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.checkpointApplied(operation.record.opId, {ok: true}, "sha256:b");
    assert.equal((await journal.listOpen()).length, 1);

    const restarted = new OperationJournal(root);
    await restarted.reconcile("sha256:b");
    assert.deepEqual(await restarted.listOpen(), []);
    const recent = await restarted.listRecent(10);
    assert.ok(recent.some((record) => record.opId === operation.record.opId && record.phase === "committed"));

    const replay = await restarted.begin({
      tool: "fb_edit_rules",
      requestHash: "req-applied",
      idempotencyKey: "key-applied",
      expectedRevision: "sha256:a",
      preRevision: "sha256:b",
    });
    assert.deepEqual(replay.cachedResult, {ok: true});
  });
});

test("OperationJournal re-executes a failed key only with the same payload", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-retry",
      idempotencyKey: "key-retry",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.fail(operation.record.opId, "RULE_NOT_FOUND");
    const retry = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-retry",
      idempotencyKey: "key-retry",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    assert.notEqual(retry.record.opId, operation.record.opId);
    assert.equal(retry.record.phase, "prepared");
  });
});

test("OperationJournal marks an unverifiable operation unknown until recovery", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-unknown",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.markApplying(operation.record.opId);
    await journal.reconcile("sha256:c");
    const open = await journal.listOpen();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.phase, "unknown");
    await journal.recover(operation.record.opId, "rolled_back");
    assert.deepEqual(await journal.listOpen(), []);
  });
});

test("OperationJournal refuses to replay a failed key with a different request", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-fail",
      idempotencyKey: "key-fail",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.fail(operation.record.opId, "EDIT_FAILED");
    await assert.rejects(
      () => journal.begin({
        tool: "fb_edit_rules",
        requestHash: "req-fail-2",
        idempotencyKey: "key-fail",
        expectedRevision: "sha256:b",
        preRevision: "sha256:b",
      }),
      /IDEMPOTENCY_KEY_REUSED/,
    );
  });
});
