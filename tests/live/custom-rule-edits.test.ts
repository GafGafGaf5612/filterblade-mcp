import test from "node:test";
import assert from "node:assert/strict";
import {connectLive, ensureCustomRule, removeCustomRule} from "./support.js";
import type {SnapshotMeta} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";

test("live custom rule edits", {skip: !live}, async (t) => {
  const {cdp, session, store} = await connectLive();
  const ensured = await ensureCustomRule(session, cdp);
  if (!ensured) {
    t.skip("no loaded custom rule or frozen template is available");
    cdp.close();
    return;
  }
  try {
    const status = await session.status();
    const rule = ensured.rule;
    const beforePriority = Number(rule.priority);
    const nextPriority = beforePriority < 1_000_000 ? beforePriority + 1 : beforePriority - 1;

    const dry = await session.editCustomRule({
      expectedRevision: status.revision,
      dryRun: true,
      ops: [{entryId: rule.entryId, op: "setPriority", priority: nextPriority}],
    });
    assert.equal(dry.dryRun, true);
    assert.equal((await session.status()).revision, status.revision);
    assert.equal(Number((await session.getCustomRule(rule.entryId)).priority), beforePriority);

    const applied = await session.editCustomRule({
      expectedRevision: status.revision,
      ops: [{entryId: rule.entryId, op: "setPriority", priority: nextPriority}],
    });
    const storeSnapshots = await store.listSnapshots();
    const pre: SnapshotMeta | undefined = storeSnapshots.find(
      (snapshot) => snapshot.tool === "fb_edit_custom_rule" && snapshot.label === "pre-edit",
    );
    try {
      assert.equal(applied.changes[0]?.property, "priority");
      assert.equal(Number((await session.getCustomRule(rule.entryId)).priority), nextPriority);
      assert.ok(pre, "pre-edit snapshot should exist");
    } finally {
      if (pre && !ensured.created) {
        await session.revert(pre.id, applied.revision);
      } else {
        await session.editCustomRule({
          expectedRevision: applied.revision,
          ops: [{entryId: rule.entryId, op: "setPriority", priority: beforePriority}],
        });
      }
      assert.equal(Number((await session.getCustomRule(rule.entryId)).priority), beforePriority);
      assert.equal((await session.status()).pendingOperation, null);
    }
  } finally {
    if (ensured.created) await removeCustomRule(session, ensured.rule.entryId).catch(() => undefined);
    cdp.close();
  }
});
