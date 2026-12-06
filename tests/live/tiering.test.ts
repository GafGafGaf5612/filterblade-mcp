import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";
import {revisionOf} from "../../src/core/revision.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live tier list writes", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));

    const listId = 1000016;
    const before = await session.status();
    const beforeState = await session.getState() as {saveStateContent: string};
    const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
    const list = await session.getTierList(listId);
    const source = list.entries.find((entry) => entry.baseTypes.includes("Ring")) ??
      list.entries.find((entry) => entry.baseTypes.length > 0);
    assert.ok(source, "no tier-list entry with base types");
    const item = source.baseTypes.includes("Ring") ? "Ring" : source.baseTypes[0];
    const destination = list.entries.find((entry) => entry.entryId !== source.entryId && entry.tier !== source.tier);
    assert.ok(destination, "no second tier to move into");
    const originalLocked = source.lockedBaseTypes.includes(item);
    const stamp = Date.now();
    let mutated = false;
    let restoreError: unknown = null;
    try {
      const dry = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        dryRun: true,
        ops: [{
          op: "move",
          items: [item],
          targetTier: destination.tier,
          targetEntryId: destination.entryId,
        }],
      });
      assert.equal(dry.dryRun, true);
      assert.deepEqual(dry.changes, [{
        baseType: item,
        from: {entryId: source.entryId, tier: source.tier, locked: originalLocked},
        to: {entryId: destination.entryId, tier: destination.tier, locked: originalLocked},
      }]);
      const afterDryState = await session.getState() as {saveStateContent: string};
      assert.equal(
        revisionOf(JSON.parse(afterDryState.saveStateContent)),
        beforeContent,
        "tier-list dry run did not restore content",
      );
      const afterDry = await session.getTierList(listId);
      assert.equal(
        afterDry.entries.find((entry) => entry.entryId === source.entryId)?.lockedBaseTypes.includes(item),
        originalLocked,
        "tier-list dry run did not restore lock state",
      );

      mutated = true;
      const applied = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        idempotencyKey: `live-tier-${stamp}-set`,
        ops: [{
          op: "move",
          items: [item],
          targetTier: destination.tier,
          targetEntryId: destination.entryId,
        }],
      });
      assert.equal(applied.dryRun, false);
      assert.equal(applied.changes[0]?.to?.entryId, destination.entryId);
      const moved = await session.getTierList(listId);
      assert.equal(
        moved.entries.find((entry) => entry.entryId === source.entryId)?.baseTypes.includes(item),
        false,
      );
      assert.ok(
        moved.entries.find((entry) => entry.entryId === destination.entryId)?.baseTypes.includes(item),
      );
      assert.equal(
        moved.entries.find((entry) => entry.entryId === destination.entryId)?.lockedBaseTypes.includes(item),
        originalLocked,
      );

      const back = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        idempotencyKey: `live-tier-${stamp}-back`,
        ops: [{
          op: "move",
          items: [item],
          targetTier: source.tier,
          targetEntryId: source.entryId,
        }],
      });
      assert.equal(back.changes[0]?.to?.entryId, source.entryId);
      const restored = await session.getTierList(listId);
      assert.ok(
        restored.entries.find((entry) => entry.entryId === source.entryId)?.baseTypes.includes(item),
      );
      assert.equal(
        restored.entries.find((entry) => entry.entryId === source.entryId)?.lockedBaseTypes.includes(item),
        originalLocked,
      );

      const stale = await session.status();
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          tierListId: listId,
          ops: [{
            op: "move",
            items: [item],
            targetTier: destination.tier,
            targetEntryId: destination.entryId,
          }],
        }),
        /STATE_CHANGED/,
      );
      assert.equal((await session.status()).revision, stale.revision);
    } finally {
      const currentState = await session.getState() as {saveStateContent: string};
      const currentContent = revisionOf(JSON.parse(currentState.saveStateContent));
      if (mutated && currentContent !== beforeContent) {
        try {
          const snapshots = await session.listSnapshots(200);
          const targetSnapshot = snapshots.find(
            (snapshot) => snapshot.label === "pre-fb_edit_tier_list" && snapshot.revision === before.revision,
          )?.id;
          if (!targetSnapshot) throw new Error("no pre-tier-list-edit snapshot for the live test");
          await session.revert(
            targetSnapshot,
            (await session.status()).revision,
            `live-tier-${stamp}-restore`,
          );
        } catch (error) {
          restoreError = error;
        }
      }
    }

    const finalState = await session.getState() as {saveStateContent: string};
    const finalContent = revisionOf(JSON.parse(finalState.saveStateContent));
    assert.equal(
      finalContent,
      beforeContent,
      `live tier-list state was not restored: ${String(restoreError ?? "content mismatch")}`,
    );
    const open = (await session.listOperations(50)).filter(
      (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
    );
    assert.deepEqual(open, []);
  } finally {
    cdp.close();
  }
});

test("live btm writes", {skip: !live}, async (t) => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));

    const before = await session.status();
    const beforeState = await session.getState() as {saveStateContent: string};
    const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
    const allBtms = await session.listBtm();
    let candidate: {name: string; details: Awaited<ReturnType<typeof session.getBtm>>} | null = null;
    for (const summary of allBtms.btms) {
      if ((summary.tierCount ?? 0) < 2) continue;
      const details = await session.getBtm(summary.btmName);
      if (details.changes.length === 0) continue;
      candidate = {name: summary.btmName, details};
      break;
    }
    if (!candidate) {
      t.skip("no BTM with writable changes and at least two tiers");
      cdp.close();
      return;
    }
    const btmName = candidate.name;
    const btm = candidate.details;
    const change = btm.changes.find((entry) => entry.baseType.length > 0);
    assert.ok(change, "no usable BTM base type in the live filter");
    const baseType = change.baseType;
    const original: {tier: number; mode: number} = {tier: change.tier, mode: change.mode};
    const tierCount = allBtms.btms.find((entry) => entry.btmName === btmName)?.tierCount ?? 0;
    const targetTier = original.tier === 0 ? 1 : 0;
    assert.ok(targetTier < tierCount);
    const stamp = Date.now();
    let restoreError: unknown = null;
    let mutated = false;
    try {
      const dry = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName,
        dryRun: true,
        ops: [{op: "set", baseType, tier: targetTier}],
      });
      assert.equal(dry.dryRun, true);
      assert.deepEqual(dry.changes, [{
        baseType,
        from: original,
        to: {tier: targetTier, mode: 0},
      }]);
      const afterDryState = await session.getState() as {saveStateContent: string};
      assert.equal(
        revisionOf(JSON.parse(afterDryState.saveStateContent)),
        beforeContent,
        "dry run did not restore content",
      );

      mutated = true;
      const applied = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName,
        idempotencyKey: `live-btm-${stamp}-set`,
        ops: [{op: "set", baseType, tier: targetTier}],
      });
      assert.equal(applied.dryRun, false);
      assert.deepEqual(applied.changes, [{
        baseType,
        from: original,
        to: {tier: targetTier, mode: 0},
      }]);
      const setEntry = (await session.getBtm(btmName)).changes.find(
        (entry) => entry.baseType === baseType,
      );
      assert.equal(setEntry?.tier, targetTier);

      const back = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName,
        idempotencyKey: `live-btm-${stamp}-back`,
        ops: [{op: "set", baseType, tier: original.tier, mode: original.mode as 0 | 2}],
      });
      assert.equal(back.changes[0]?.to.tier, original.tier);
      const backEntry = (await session.getBtm(btmName)).changes.find(
        (entry) => entry.baseType === baseType,
      );
      assert.deepEqual(
        backEntry ? {tier: backEntry.tier, mode: backEntry.mode} : null,
        original,
      );

      const stale = await session.status();
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          btmName,
          ops: [{op: "set", baseType, tier: targetTier}],
        }),
        /STATE_CHANGED/,
      );
      assert.equal((await session.status()).revision, stale.revision);
    } finally {
      const currentState = await session.getState() as {saveStateContent: string};
      const currentContent = revisionOf(JSON.parse(currentState.saveStateContent));
      if (mutated && currentContent !== beforeContent) {
        try {
          const snapshots = await session.listSnapshots(200);
          const targetSnapshot = snapshots.find(
            (snapshot) => snapshot.label === "pre-fb_edit_btm" && snapshot.revision === before.revision,
          )?.id;
          if (!targetSnapshot) throw new Error("no pre-btm-edit snapshot for the live test");
          await session.revert(
            targetSnapshot,
            (await session.status()).revision,
            `live-btm-${stamp}-restore`,
          );
        } catch (error) {
          restoreError = error;
        }
      }
    }

    const finalState = await session.getState() as {saveStateContent: string};
    const finalContent = revisionOf(JSON.parse(finalState.saveStateContent));
    assert.equal(
      finalContent,
      beforeContent,
      `live BTM state was not restored: ${String(restoreError ?? "content mismatch")}`,
    );
    const open = (await session.listOperations(50)).filter(
      (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
    );
    assert.deepEqual(open, []);
  } finally {
    cdp.close();
  }
});
