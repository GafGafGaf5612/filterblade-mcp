import test from "node:test";
import assert from "node:assert/strict";
import {mkdir, rm} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live public filter list and load", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const backupPath = path.join(projectRoot, "state", "live-public-backup.filterBladeSaveFile");
  await mkdir(path.dirname(backupPath), {recursive: true});
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    const before = await session.status();
    const saved = await session.saveState("state/live-public-backup.filterBladeSaveFile");
    assert.equal(saved.revision, before.revision);
    try {
      const listed = await (async () => {
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            return await session.listPublicFilters({limit: 100});
          } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
        throw lastError;
      })();
      assert.ok(listed.filters.length > 0);
      const filter = listed.filters[0];
      const loaded = await session.loadPublicFilter({
        saveStateName: String(filter.saveStateName),
        expectedRevision: before.revision,
      });
      assert.ok(loaded.revision.length > 0);
      assert.ok(loaded.changeCount >= 0);
    } finally {
      const current = await session.status();
      if (current.revision !== saved.revision) {
        await session.loadState(backupPath, current.revision, {allowBaseMismatch: true});
      }
    }
  } finally {
    await cdp.close();
    await rm(backupPath, {force: true});
  }
});
