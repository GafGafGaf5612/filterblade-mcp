import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live cross-section rule move", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const store = new StateStore(process.cwd());
    const session = new FilterBladeSession(bridge, store);
    const status = await session.status();
    if (!status.saveLoaded) {
      const result = await bridge.call<any>("applyCustomRuleEdits", [[], {
        expectedRevision: status.revision,
        dryRun: true,
      }]);
      assert.equal(result.error.code, "CUSTOMIZER_NOT_LOADED");
      return;
    }

    const sections = await session.listSections();
    assert.ok(sections.sections.length > 1);
    assert.ok(sections.sections.every((section) => section.capabilities.includes("read")));
    const rules = await session.listCustomRules();
    const rule = rules.rules.find((candidate) => candidate.targetWaypoint != null);
    assert.ok(rule, "a loaded custom rule with a target is required");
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
      if (pre) {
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
    cdp.close();
  }
});
