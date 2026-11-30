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
    assert.equal(tierLists.tierLists.length, 82);
    const uniques = tierLists.tierLists.find((list) => list.tierListId === "1000016");
    assert.ok(uniques);
    assert.equal(uniques.label, "Uniques");
    assert.equal(uniques.groups.includes("Uniques"), true);
    assert.ok(uniques.entryCount >= 10);

    const tierList = await session.getTierList(1000016);
    assert.match(tierList.revision, /^sha256:/);
    const tierOne = tierList.entries.find((entry) => entry.entryId === "355");
    assert.ok(tierOne);
    assert.equal(tierOne.name, "S - 1+ divine");
    assert.equal(tierOne.tier, "t1");
    assert.ok(tierOne.baseTypes.includes("Abyss Tablet"));

    const btms = await session.listBtm();
    assert.match(btms.revision, /^sha256:/);
    const gearSummary = btms.btms.find((btm) => btm.btmName === "MasterBtmGear");
    assert.ok(gearSummary);
    assert.equal(gearSummary.tierCount, 4);
    assert.equal(gearSummary.catchall, true);
    assert.equal(gearSummary.changeCount, 301);
    assert.equal(gearSummary.lockedCount, 0);

    const jewellerySummary = btms.btms.find((btm) => btm.btmName === "MasterBtmJewellery");
    assert.ok(jewellerySummary);
    assert.equal(jewellerySummary.tierCount, 4);
    assert.equal(jewellerySummary.catchall, false);
    assert.equal(jewellerySummary.changeCount, 14);

    const gear = await session.getBtm("MasterBtmGear");
    assert.equal(gear.changeCount, 301);
    assert.deepEqual(gear.tiers.map((tier) => tier.tier), [0, 1, 2, 3, 4]);
    assert.equal(gear.changes.find((change) => change.baseType === "Pyrophyte Staff")?.tier, 4);
    assert.equal(gear.tiers.find((tier) => tier.tier === 4)?.baseTypes.includes("Pyrophyte Staff"), true);
    assert.deepEqual(gear.unknownBaseTypes, []);

    const after = await session.getState() as {saveStateContent: string};
    assert.equal(revisionOf(JSON.parse(after.saveStateContent)), beforeContent);
  } finally {
    cdp.close();
  }
});
