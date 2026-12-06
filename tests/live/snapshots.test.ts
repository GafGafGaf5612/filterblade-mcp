import test from "node:test";
import assert from "node:assert/strict";
import {access, rm} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live snapshot list, tag, prune dry-run, and export", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    await session.saveState("state/live-snapshot-save.filterBladeSaveFile");
    const snapshots = await session.listSnapshots(10);
    assert.ok(snapshots.length > 0);
    const latest = snapshots[0];
    assert.ok(latest != null);
    const tagged = await session.tagSnapshot(latest.id, "agent-snapshot-test");
    assert.equal(tagged.label, "agent-snapshot-test");
    const pruned = await session.pruneSnapshots({keep: 5, dryRun: true});
    assert.equal(pruned.dryRun, true);
    assert.ok(pruned.removed >= 0);
    const exported = await session.exportSnapshot({
      snapshotId: latest.id,
      path: "state/live-snapshot-export.filterBladeSaveFile",
    });
    assert.ok(exported.bytes > 0);
    await access(exported.path);
  } finally {
    await cdp.close();
    await rm("state/live-snapshot-save.filterBladeSaveFile", {force: true});
    await rm("state/live-snapshot-export.filterBladeSaveFile", {force: true});
  }
});
