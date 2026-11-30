import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";
import {revisionOf} from "../../src/core/revision.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live btm writes", {skip: !live}, async () => {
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
    const btm = await session.getBtm("MasterBtmGear");
    assert.ok(btm.changeCount > 200);
    const candidates = ["Akoyan Spear", "Fortified Hammer", "Adherent Cuffs"];
    let baseType: string | null = null;
    let original: {tier: number; mode: number} | null = null;
    for (const candidate of candidates) {
      const change = btm.changes.find((entry) => entry.baseType === candidate);
      if (change) {
        baseType = candidate;
        original = {tier: change.tier, mode: change.mode};
        break;
      }
    }
    assert.ok(baseType && original, "no usable BTM base type in the live filter");
    const targetTier = original.tier === 3 ? 1 : 3;
    const stamp = Date.now();
    let restoreError: unknown = null;
    let mutated = false;
    try {
      const dry = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName: "MasterBtmGear",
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
        btmName: "MasterBtmGear",
        idempotencyKey: `live-btm-${stamp}-set`,
        ops: [{op: "set", baseType, tier: targetTier}],
      });
      assert.equal(applied.dryRun, false);
      assert.deepEqual(applied.changes, [{
        baseType,
        from: original,
        to: {tier: targetTier, mode: 0},
      }]);
      const setEntry = (await session.getBtm("MasterBtmGear")).changes.find(
        (entry) => entry.baseType === baseType,
      );
      assert.equal(setEntry?.tier, targetTier);

      const back = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName: "MasterBtmGear",
        idempotencyKey: `live-btm-${stamp}-back`,
        ops: [{op: "set", baseType, tier: original.tier, mode: original.mode as 0 | 2}],
      });
      assert.equal(back.changes[0]?.to.tier, original.tier);
      const backEntry = (await session.getBtm("MasterBtmGear")).changes.find(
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
          btmName: "MasterBtmGear",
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
