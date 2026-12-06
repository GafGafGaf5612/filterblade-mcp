import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;
const FIXTURE = path.join("tests", "fixtures", "start.filterBladeSaveFile");

test("live operation journal", {skip: !live}, async (t) => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const initial = await session.status();
    await session.loadState(FIXTURE, initial.revision, {allowBaseMismatch: true});

    await t.test("replays a dry-run edit by idempotency key", async () => {
      const before = await session.status();
      const beforeState = await session.getState() as {saveStateContent?: string};
      const input = {
        expectedRevision: before.revision,
        dryRun: true,
        idempotencyKey: `live-s0a-${Date.now()}`,
        edits: [{id: "Uniques Tier 1", style: {styleCombo: null, textColor: "rgb(7, 8, 9)"}}],
      };
      const first = await session.editRules(input);
      assert.ok(first.operationId);
      const afterFirst = await session.status();
      const second = await session.editRules({
        ...input,
        expectedRevision: afterFirst.revision,
      });
      assert.equal(second.operationId, first.operationId);
      assert.equal(second.revision, first.revision);
      const afterState = await session.getState() as {saveStateContent?: string};
      assert.equal(afterState.saveStateContent, beforeState.saveStateContent);
      const status = await session.status();
      assert.equal(status.pendingOperation, null);
      assert.equal(status.recoveryRequired, false);
      const reconciliation = await session.reconcileOperations();
      assert.deepEqual(reconciliation.open, []);
    });
    await t.test("starts and waits for an async load", async () => {
      const before = await session.status();
      const key = `live-s0b3-${Date.now()}`;
      const started = await session.startLoadState(FIXTURE, before.revision, {
        allowBaseMismatch: true,
        idempotencyKey: key,
      });
      assert.equal(started.reused, false);
      assert.match(started.operationId, /^[0-9a-f-]{36}$/);
      const done = await session.waitOperation(started.operationId, 50_000, 100);
      assert.equal(done.phase, "committed");
      assert.equal(done.running, false);
      assert.ok(done.result && typeof done.result === "object");
      const replay = await session.startLoadState(FIXTURE, before.revision, {
        allowBaseMismatch: true,
        idempotencyKey: key,
      });
      assert.equal(replay.operationId, started.operationId);
      assert.equal(replay.reused, true);
    });
  } finally {
    cdp.close();
  }
});
