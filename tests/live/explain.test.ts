import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live explain item returns the matching rule", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const result = await session.explainItem({
      itemText: "Rarity: Rare\nTest Item\nIron Ring\n--------\nItem Level: 80\n",
      areaLevel: 80,
    });
    assert.equal(result.item.baseType, "Iron Ring");
    assert.ok(result.matched != null);
    assert.ok(String(result.matched.entryId).length > 0);
    assert.ok(Array.isArray(result.continueMatches));
  } finally {
    await cdp.close();
  }
});
