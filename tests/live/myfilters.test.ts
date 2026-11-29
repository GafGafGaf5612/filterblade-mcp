import test from "node:test";
import assert from "node:assert/strict";
import {access} from "node:fs/promises";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1" && process.env.FILTERBLADE_LIVE_MYFILTERS === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live My Filters create, update, load, and delete", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  let created: {saveStateName: string; iterationCount: number} | null = null;
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const status = await session.status();
    assert.equal(status.loggedIn, true, "log in in the dedicated browser before running this test");

    const name = `Agent Test ${new Date().toISOString()}`;
    try {
      created = await session.myFiltersSave({
        mode: "create",
        name,
        expectedRevision: status.revision,
      });
      assert.equal(created.iterationCount, 0);

      const updated = await session.myFiltersSave({
        mode: "update",
        name,
        saveStateName: created.saveStateName,
        expectedRevision: status.revision,
        expectedIterationCount: created.iterationCount,
      });
      assert.equal(updated.iterationCount, created.iterationCount + 1);

      const beforeLoad = await session.status();
      const loaded = await session.myFiltersLoad(created.saveStateName, beforeLoad.revision, updated.iterationCount);
      assert.match(loaded.revision, /^sha256:[0-9a-f]{64}$/);

      const list = await session.myFiltersList();
      assert.ok(list.some((filter) => filter.saveStateName === created?.saveStateName));
    } finally {
      if (created) {
        const current = await session.status();
        const deleted = await session.myFiltersDelete(
          created.saveStateName,
          current.revision,
          created.iterationCount + 1,
          "DELETE",
        );
        assert.equal(deleted.deleted, true);
        await access(deleted.backupPath);
        const after = await session.myFiltersList();
        assert.equal(
          after.some((filter) => filter.saveStateName === created?.saveStateName),
          false,
        );
      }
    }
  } finally {
    cdp.close();
  }
});
