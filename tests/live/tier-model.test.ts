import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {revisionOf} from "../../src/core/revision.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live tier and btm read model", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));

    const before = await session.getState() as {saveStateContent: string};
    const beforeContent = revisionOf(JSON.parse(before.saveStateContent));

    const tierLists = await session.listTierLists();
    assert.match(tierLists.revision, /^sha256:/);
    assert.ok(tierLists.tierLists.length > 0);
    const uniques = tierLists.tierLists.find((list) => list.tierListId === "1000016");
    assert.ok(uniques);
    assert.equal(uniques.label, "Uniques");
    assert.equal(uniques.groups.includes("Uniques"), true);
    assert.ok(uniques.entryCount >= 1);

    const tierList = await session.getTierList(1000016);
    assert.match(tierList.revision, /^sha256:/);
    assert.ok(tierList.entries.length > 0);
    const tierOne = tierList.entries.find((entry) => entry.tier === "t1") ?? tierList.entries[0]!;
    assert.ok(tierOne.name.length > 0);
    assert.ok(Array.isArray(tierOne.baseTypes));

    const btms = await session.listBtm();
    assert.match(btms.revision, /^sha256:/);
    const gearSummary = btms.btms.find((btm) => btm.btmName === "MasterBtmGear");
    assert.ok(gearSummary);
    assert.ok((gearSummary.tierCount ?? 0) >= 1);
    assert.equal(typeof gearSummary.catchall, "boolean");
    assert.ok(gearSummary.changeCount >= 0);
    assert.ok(gearSummary.lockedCount >= 0);

    const jewellerySummary = btms.btms.find((btm) => btm.btmName === "MasterBtmJewellery");
    if (jewellerySummary) {
      assert.ok((jewellerySummary.tierCount ?? 0) >= 1);
      assert.equal(typeof jewellerySummary.catchall, "boolean");
      assert.ok(jewellerySummary.changeCount >= 0);
    }

    const gear = await session.getBtm("MasterBtmGear");
    assert.ok(gear.changeCount >= 0);
    assert.ok(gear.tiers.length >= 1);
    assert.ok(Array.isArray(gear.changes));
    assert.ok(Array.isArray(gear.unknownBaseTypes));
    const sample = gear.changes[0];
    if (sample) {
      assert.ok(gear.tiers.some((tier) => tier.tier === sample.tier));
    }

    const after = await session.getState() as {saveStateContent: string};
    assert.equal(revisionOf(JSON.parse(after.saveStateContent)), beforeContent);
  } finally {
    cdp.close();
  }
});
