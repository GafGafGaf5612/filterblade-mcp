import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readdir, rm, writeFile} from "node:fs/promises";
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

    await assert.rejects(
      () => journal.begin({
        tool: "fb_load_state",
        requestHash: "req-1",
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
    await journal.markApplying(open.record.opId);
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
    assert.equal((await journal.listOpen()).length, 1);
    await journal.recover(open.record.opId, "rolled_back");
    assert.deepEqual(await journal.listOpen(), []);
    const recent = await journal.listRecent(10);
    assert.ok(recent.some((record) => record.opId === open.record.opId && record.phase === "rolled_back"));
  });
});

test("OperationJournal fails a prepared record without recovery", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_load_state",
      requestHash: "req-prepared",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.reconcile("sha256:b");
    assert.deepEqual(await journal.listOpen(), []);
    const recent = await journal.listRecent(10);
    assert.ok(recent.some((record) => record.opId === operation.record.opId && record.phase === "failed"));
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

    // A successful no-op (dryRun or export) records postRevision == preRevision.
    // The applied checkpoint must win over the pre-revision guess.
    const noop = await restarted.begin({
      tool: "fb_export_all",
      requestHash: "req-noop",
      expectedRevision: null,
      preRevision: "sha256:b",
    });
    await restarted.checkpointApplied(noop.record.opId, {files: []}, "sha256:b");
    await restarted.reconcile("sha256:b");
    const afterNoop = await restarted.listRecent(10);
    assert.ok(afterNoop.some((record) => record.opId === noop.record.opId && record.phase === "committed"));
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
    await journal.reconcile("sha256:a");
    const stillOpen = await journal.listOpen();
    assert.equal(stillOpen.length, 1);
    assert.equal(stillOpen[0]?.phase, "unknown");
    await journal.recover(operation.record.opId, "rolled_back");
    assert.deepEqual(await journal.listOpen(), []);
  });
});

test("OperationJournal does not infer a cloud-only outcome from an unchanged revision", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const applying = await journal.begin({
      tool: "fb_my_filters_save",
      requestHash: "cloud-1",
      idempotencyKey: "cloud-key-1",
      revisionObservable: false,
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    assert.equal(applying.record.revisionObservable, false);
    await journal.markApplying(applying.record.opId);
    await journal.reconcile("sha256:a");
    const open = await journal.listOpen();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.phase, "unknown");
    await journal.recover(applying.record.opId, "rolled_back");

    const applied = await journal.begin({
      tool: "fb_my_filters_save",
      requestHash: "cloud-2",
      idempotencyKey: "cloud-key-2",
      revisionObservable: false,
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.checkpointApplied(applied.record.opId, {saveStateName: "saved"}, "sha256:a");
    await journal.reconcile("sha256:a");
    assert.deepEqual(await journal.listOpen(), []);
    const recent = await journal.listRecent(10);
    assert.ok(recent.some((record) => record.opId === applied.record.opId && record.phase === "committed"));

    const prepared = await journal.begin({
      tool: "fb_my_filters_delete",
      requestHash: "cloud-3",
      revisionObservable: false,
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.reconcile("sha256:a");
    const after = await journal.listRecent(10);
    assert.ok(after.some((record) => record.opId === prepared.record.opId && record.phase === "failed"));
  });
});

test("OperationJournal reports a corrupt record as a read failure", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_load_state",
      requestHash: "req-read",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    assert.equal((await journal.get(operation.record.opId))?.opId, operation.record.opId);
    assert.equal(await journal.get("missing-op"), null);

    const dir = path.join(root, "state", "operations");
    const name = (await readdir(dir)).find((candidate) =>
      candidate.endsWith(`-${operation.record.opId}.json`),
    );
    assert.ok(name);
    await writeFile(path.join(dir, name), "{", "utf8");
    await assert.rejects(() => journal.get(operation.record.opId), /OPERATION_READ_FAILED/);
  });
});

test("OperationJournal refuses to hide a corrupt record", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_load_state",
      requestHash: "req-corrupt",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    const dir = path.join(root, "state", "operations");
    const name = (await readdir(dir)).find((candidate) =>
      candidate.endsWith(`-${operation.record.opId}.json`),
    );
    assert.ok(name);
    await writeFile(path.join(dir, name), "{", "utf8");

    // A corrupt journal must block new work instead of silently dropping the
    // record and reporting that no operation is open.
    await assert.rejects(() => journal.listOpen(), /OPERATION_JOURNAL_CORRUPT/);
    await assert.rejects(
      () =>
        journal.begin({
          tool: "fb_edit_rules",
          requestHash: "req-after-corrupt",
          expectedRevision: "sha256:a",
          preRevision: "sha256:a",
        }),
      /OPERATION_JOURNAL_CORRUPT/,
    );
  });
});

test("OperationJournal refuses to move a terminal record back", async () => {
  await withRoot(async (root) => {
    const journal = new OperationJournal(root);
    const operation = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "req-terminal",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.complete(operation.record.opId, {ok: true}, "sha256:b");

    await assert.rejects(
      () => journal.fail(operation.record.opId, "late failure"),
      /OPERATION_ALREADY_TERMINAL/,
    );
    await assert.rejects(
      () => journal.markUnknown(operation.record.opId, "late unknown"),
      /OPERATION_ALREADY_TERMINAL/,
    );
    assert.equal((await journal.get(operation.record.opId))?.phase, "committed");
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

