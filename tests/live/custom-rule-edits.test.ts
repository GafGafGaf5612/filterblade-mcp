import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";
import type {SnapshotMeta} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live custom rule edits", {skip: !live}, async () => {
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
      const result = await bridge.call<any>("applyCustomRuleEdits", [[], {expectedRevision: status.revision, dryRun: true}]);
      assert.equal(result.error.code, "CUSTOMIZER_NOT_LOADED");
      return;
    }

    const rules = await session.listCustomRules();
    assert.ok(rules.rules.length > 0);
    const rule = rules.rules[0];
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
    const snapshots = await store.listSnapshots();
    const pre: SnapshotMeta | undefined = snapshots.find(
      (snapshot) => snapshot.tool === "fb_edit_custom_rule" && snapshot.label === "pre-edit",
    );
    try {
      assert.equal(applied.changes[0]?.property, "priority");
      assert.equal(Number((await session.getCustomRule(rule.entryId)).priority), nextPriority);
      assert.ok(pre, "pre-edit snapshot should exist");
    } finally {
      if (pre) {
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
    cdp.close();
  }
});
