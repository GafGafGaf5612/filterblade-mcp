import test from "node:test";
import assert from "node:assert/strict";
import {connectLive, ensureCustomRule, removeCustomRule} from "./support.js";

const live = process.env.FILTERBLADE_LIVE === "1";

test("live cross-section rule move", {skip: !live}, async (t) => {
  const {cdp, session, store} = await connectLive();
  const ensured = await ensureCustomRule(session, cdp);
  if (!ensured) {
    t.skip("no loaded custom rule or frozen template is available");
    cdp.close();
    return;
  }
  try {
    const status = await session.status();
    const sections = await session.listSections();
    assert.ok(sections.sections.length > 1);
    assert.ok(sections.sections.every((section) => section.capabilities.includes("read")));
    const rule = ensured.rule;
    if (rule.targetWaypoint == null) {
      t.skip("the custom rule has no target section");
      return;
    }
    const beforeTarget = rule.targetWaypoint;
    const beforeSection = rule.targetSection;
    const destination = sections.sections.find((section) => section.id !== beforeTarget);
    assert.ok(destination, "a different target section is required");

    const dry = await session.editCustomRule({
      expectedRevision: status.revision,
      dryRun: true,
      ops: [{entryId: rule.entryId, op: "setTarget", waypointId: destination.id}],
    });
    assert.equal(dry.dryRun, true);
    assert.equal((await session.status()).revision, status.revision);
    assert.equal((await session.getCustomRule(rule.entryId)).targetWaypoint, beforeTarget);

    const applied = await session.editCustomRule({
      expectedRevision: status.revision,
      ops: [{entryId: rule.entryId, op: "setTarget", waypointId: destination.id}],
    });
    const preId = (await session.listOperations(1))[0]?.preSnapshotId ?? null;
    const snapshots = await store.listSnapshots();
    const pre = preId == null ? undefined : snapshots.find((snapshot) => snapshot.id === preId);
    try {
      assert.equal(applied.changes[0]?.property, "target");
      const moved = await session.getCustomRule(rule.entryId);
      assert.equal(moved.targetWaypoint, destination.id);
      assert.equal(moved.targetSection, destination.name);
    } finally {
      if (pre && !ensured.created) {
        await session.revert(pre.id, applied.revision);
      } else {
        await session.editCustomRule({
          expectedRevision: applied.revision,
          ops: [{entryId: rule.entryId, op: "setTarget", waypointId: beforeTarget!}],
        });
      }
      const restored = await session.getCustomRule(rule.entryId);
      assert.equal(restored.targetWaypoint, beforeTarget);
      assert.equal(restored.targetSection, beforeSection);
      assert.equal((await session.status()).pendingOperation, null);
    }
  } finally {
    if (ensured.created) await removeCustomRule(session, ensured.rule.entryId).catch(() => undefined);
    cdp.close();
  }
});
