import test from "node:test";
import assert from "node:assert/strict";
import {revisionOf} from "../../src/core/revision.js";
import {connectLive, ensureCustomizer} from "./support.js";

const live = process.env.FILTERBLADE_LIVE === "1";

test("live tier structure writes", {skip: !live}, async (t) => {
  const {cdp, session} = await connectLive();
  try {
    if (!(await ensureCustomizer(cdp))) {
      t.skip("Customize did not load");
      return;
    }
    const listId = 1000016;
    try {
      await session.getTierList(listId);
    } catch {
      t.skip(`tier list ${listId} is not available`);
      return;
    }
    const before = await session.status();
    const beforeState = await session.getState() as {saveStateContent: string};
    const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
    const beforeList = await session.getTierList(listId);
    const stamp = Date.now();
    let mutated = false;
    let createdId: string | null = null;
    let restoreError: unknown = null;

    try {
      const dry = await session.editTierStructure({
        expectedRevision: before.revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "addTier", name: "D5 Live Dry Tier"}],
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.revision, before.revision);
      assert.equal(dry.createdEntryId ?? null, null);
      const afterDryState = await session.getState() as {saveStateContent: string};
      assert.equal(revisionOf(JSON.parse(afterDryState.saveStateContent)), beforeContent);
      assert.equal((await session.getTierList(listId)).entries.length, beforeList.entries.length);

      mutated = true;
      const added = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        idempotencyKey: `live-tier-structure-${stamp}-add`,
        ops: [{op: "addTier", name: "D5 Live Tier"}],
      });
      createdId = String(added.createdEntryId);
      assert.ok(createdId.startsWith("?"));
      const addedList = await session.getTierList(listId);
      const addedEntry = addedList.entries.find((entry) => entry.entryId === createdId);
      assert.ok(addedEntry);
      assert.equal(addedEntry.name, "D5 Live Tier");
      assert.deepEqual(addedEntry.baseTypes, []);

      const renamed = await session.editTierStructure({
        expectedRevision: added.revision,
        tierListId: listId,
        idempotencyKey: `live-tier-structure-${stamp}-rename`,
        ops: [{op: "renameTier", entryId: createdId, name: "D5 Live Tier Renamed"}],
      });
      assert.equal(renamed.changes[0]?.to, "D5 Live Tier Renamed");
      assert.equal(
        (await session.getTierList(listId)).entries.find((entry) => entry.entryId === createdId)?.name,
        "D5 Live Tier Renamed",
      );

      const added2 = await session.editTierStructure({
        expectedRevision: renamed.revision,
        tierListId: listId,
        idempotencyKey: `live-tier-structure-${stamp}-add2`,
        ops: [{op: "addTier", name: "D5 Live Tier B"}],
      });
      const secondId = String(added2.createdEntryId);
      assert.ok(secondId.startsWith("?"));
      const dryReorder = await session.editTierStructure({
        expectedRevision: added2.revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "reorderTiers", order: [secondId, createdId]}],
      });
      assert.equal(dryReorder.changes[0]?.property, "reorderTiers");
      const reordered = await session.editTierStructure({
        expectedRevision: dryReorder.revision,
        tierListId: listId,
        idempotencyKey: `live-tier-structure-${stamp}-reorder`,
        ops: [{op: "reorderTiers", order: [secondId, createdId]}],
      });
      assert.equal(reordered.changes[0]?.property, "reorderTiers");
      const reorderState = await session.getState() as {saveStateContent: string};
      const reorderContent = JSON.parse(reorderState.saveStateContent);
      const guiOrders = Object.values(reorderContent.metaData?.CustomRuleGuiOrders ?? {})
        .flatMap((value) => Array.isArray((value as {guiOrders?: unknown[]}).guiOrders)
          ? (value as {guiOrders: Array<{entryId?: unknown}>}).guiOrders.map((entry) => String(entry.entryId))
          : []);
      assert.deepEqual(guiOrders.filter((entryId) => entryId === createdId || entryId === secondId), [secondId, createdId]);

      const removedSecond = await session.editTierStructure({
        expectedRevision: reordered.revision,
        tierListId: listId,
        ops: [{op: "removeTier", entryId: secondId}],
      });
      const dryRemove = await session.editTierStructure({
        expectedRevision: removedSecond.revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "removeTier", entryId: createdId}],
      });
      assert.equal(dryRemove.dryRun, true);
      assert.equal(dryRemove.changes[0]?.property, "removeTier");

      const removed = await session.editTierStructure({
        expectedRevision: dryRemove.revision,
        tierListId: listId,
        idempotencyKey: `live-tier-structure-${stamp}-remove`,
        ops: [{op: "removeTier", entryId: createdId}],
      });
      assert.equal(removed.changes[0]?.property, "removeTier");
      const afterRemoveState = await session.getState() as {saveStateContent: string};
      const afterRemoveContent = JSON.parse(afterRemoveState.saveStateContent);
      const residual = (afterRemoveContent.changeGroups ?? [])
        .flatMap((group: {groupChanges?: Array<{changeValue?: {entryId?: unknown}}>}) => group.groupChanges ?? [])
        .some((change: {changeValue?: {entryId?: unknown}}) => String(change.changeValue?.entryId) === added.createdEntryId);
      assert.equal(residual, false);
      createdId = null;
    } finally {
      const currentState = await session.getState() as {saveStateContent: string};
      const currentContent = revisionOf(JSON.parse(currentState.saveStateContent));
      if (mutated && currentContent !== beforeContent) {
        try {
          const snapshots = await session.listSnapshots(200);
          const targetSnapshot = snapshots.find(
            (snapshot) => snapshot.label === "pre-fb_edit_tier_structure" && snapshot.revision === before.revision,
          )?.id;
          if (!targetSnapshot) throw new Error("no pre-tier-structure snapshot for the live test");
          await session.revert(
            targetSnapshot,
            (await session.status()).revision,
            `live-tier-structure-${stamp}-restore`,
          );
        } catch (error) {
          restoreError = error;
        }
      }
    }

    const finalState = await session.getState() as {saveStateContent: string};
    assert.equal(
      revisionOf(JSON.parse(finalState.saveStateContent)),
      beforeContent,
      `live tier-structure state was not restored: ${String(restoreError ?? "content mismatch")}`,
    );
    const open = (await session.listOperations(50)).filter(
      (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
    );
    assert.deepEqual(open, []);
  } finally {
    cdp.close();
  }
});
