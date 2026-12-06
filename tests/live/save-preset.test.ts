import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live save and delete a user module", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  let presetId: string | null = null;
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const status = await session.status();
    const name = `Agent Module ${Date.now().toString(36)}`;
    const saved = await session.savePreset({
      name,
      description: "Temporary agent module",
      tags: [],
      expectedRevision: status.revision,
      confirm: "SAVE",
    });
    presetId = saved.presetId;
    const mine = await session.listPresets({scope: "my", query: name, limit: 10});
    assert.ok(mine.presets.some((preset) => preset.saveStateName === presetId));
    const deleted = await session.deletePreset({
      presetId,
      expectedIterationCount: saved.iterationCount,
      confirm: "DELETE",
    });
    assert.equal(deleted.deleted, true);
    presetId = null;
  } finally {
    if (presetId) {
      try {
        const session = new FilterBladeSession(new Bridge(cdp), new StateStore(process.cwd()));
        await session.deletePreset({presetId, expectedIterationCount: 0, confirm: "DELETE"});
      } catch (error) {
        // best effort
      }
    }
    await cdp.close();
  }
});
