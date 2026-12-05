import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {launchChrome} from "../../src/browser/launcher.js";
import {CdpConnection, selectPageTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";
import {startFakeApp} from "./fake-app/server.js";

const enabled = process.env.FILTERBLADE_CONTRACT === "1";

async function killChrome(pid: number): Promise<void> {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {stdio: "ignore"});
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // already gone
  }
}

test("tier and btm read model contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-tier-model-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-tier-model-project-"));
  let pid: number | null = null;
  let cdp: CdpConnection | null = null;

  try {
    const launched = await launchChrome({profileDir: profile, url: app.url});
    pid = launched.pid;
    const target = await selectPageTarget(`http://127.0.0.1:${launched.port}`, app.url);
    cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
    await waitForAppPage(cdp, app.url);
    const bridge = new Bridge(cdp, new URL(app.url).origin);
    await bridge.inject();
    await cdp.evaluate("window.__seedBtm()");

    await t.test("lists tier lists with labels, tiers, builders, and locks", async () => {
      const result = await bridge.call<{revision: string; tierLists: Array<Record<string, any>>}>("listTierLists");
      assert.match(result.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(result.tierLists.length, 3);
      const uniques = result.tierLists.find((list) => list.tierListId === "1000016");
      assert.ok(uniques);
      assert.equal(uniques.label, "Uniques");
      assert.equal(uniques.entryCount, 3);
      assert.equal(uniques.tierCount, 2);
      assert.deepEqual(uniques.tiers, ["t1", "t3"]);
      assert.deepEqual(uniques.groups, ["Uniques"]);
      assert.deepEqual(uniques.types, ["uniques"]);
      assert.deepEqual(uniques.builders, ["?UniquesNewTier", "?UniquesNewTiersHidden"]);
      assert.equal(uniques.lockedCount, 2);

      const gold = result.tierLists.find((list) => list.tierListId === "1000001");
      assert.ok(gold);
      assert.equal(gold.label, "Gold");
      assert.equal(gold.lockedCount, 0);

      const custom = result.tierLists.find((list) => list.tierListId === "1000094");
      assert.ok(custom);
      assert.equal(custom.tierCount, 0);
      assert.deepEqual(custom.tiers, []);
      assert.equal(custom.label, "?CUniversalCustomRuleD");
    });

    await t.test("returns tier list entries with empty tiers and locked base types", async () => {
      const details = await bridge.call<any>("getTierList", [1000016]);
      assert.match(details.revision, /^sha256:[0-9a-f]{64}$/);
      assert.deepEqual(details.lockedItems, ["Diamond", "Ring"]);
      assert.equal(details.entries.length, 3);
      const first = details.entries.find((entry: any) => entry.entryId === "355");
      assert.ok(first);
      assert.equal(first.index, 0);
      assert.equal(first.name, "Uniques Tier 1");
      assert.equal(first.tier, "t1");
      assert.equal(first.group, "Uniques");
      assert.deepEqual(first.baseTypes, ["Ring", "Diamond"]);
      assert.deepEqual(first.lockedBaseTypes, ["Ring", "Diamond"]);
      assert.equal(first.showHide, "Show");
      assert.equal(first.styleCombo, null);
      assert.equal(first.active, true);

      const custom = await bridge.call<any>("getTierList", ["1000094"]);
      assert.equal(custom.entries.length, 2);
      assert.deepEqual(custom.entries.map((entry: any) => entry.index), [0, 1]);
      assert.equal(custom.entries[0].tier, "");
      assert.equal(custom.entries[0].entryId, "?TierRuleANewTier");

      const gold = await bridge.call<any>("getTierList", [1000001]);
      assert.deepEqual(gold.lockedItems, []);

      const missing = await bridge.call<any>("getTierList", ["missing"]);
      assert.equal(missing.error.code, "TIER_LIST_NOT_FOUND");
      const prototype = await bridge.call<any>("getTierList", ["__proto__"]);
      assert.equal(prototype.error.code, "TIER_LIST_NOT_FOUND");
    });

    await t.test("lists btm definitions and current layers", async () => {
      const result = await bridge.call<{revision: string; btms: Array<Record<string, any>>}>("listBtm");
      assert.match(result.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(result.btms.length, 3);
      const gear = result.btms.find((btm) => btm.btmName === "MasterBtmGear");
      assert.ok(gear);
      assert.equal(gear.version, "1.0");
      assert.equal(gear.tierCount, 4);
      assert.equal(gear.catchall, true);
      assert.equal(gear.changeCount, 4);
      assert.equal(gear.lockedCount, 0);
      assert.equal(gear.layerId, "local");
      assert.equal(gear.layerVersion, 1);

      const jewellery = result.btms.find((btm) => btm.btmName === "MasterBtmJewellery");
      assert.ok(jewellery);
      assert.equal(jewellery.tierCount, 4);
      assert.equal(jewellery.catchall, false);
      assert.equal(jewellery.changeCount, 1);
      assert.equal(jewellery.lockedCount, 1);

      const empty = result.btms.find((btm) => btm.btmName === "MasterBtmEmpty");
      assert.ok(empty);
      assert.equal(empty.tierCount, 2);
      assert.equal(empty.changeCount, 0);
      assert.equal(empty.layerId, null);
    });

    await t.test("returns btm changes, empty tiers, locks, and unknown bases", async () => {
      const gear = await bridge.call<any>("getBtm", ["MasterBtmGear"]);
      assert.equal(gear.changeCount, 4);
      assert.deepEqual(gear.changes.map((change: any) => change.baseType), [
        "Gold Pile",
        "Mageblood",
        "Pyrophyte Staff",
        "Unknown Base",
      ]);
      assert.deepEqual(gear.changes.map((change: any) => change.tier), [4, 0, 4, 2]);
      assert.deepEqual(gear.tiers.map((tier: any) => tier.tier), [0, 1, 2, 3, 4]);
      assert.deepEqual(gear.tiers.find((tier: any) => tier.tier === 3).baseTypes, []);
      assert.deepEqual(gear.tiers.find((tier: any) => tier.tier === 4).baseTypes, [
        "Gold Pile",
        "Pyrophyte Staff",
      ]);
      assert.deepEqual(gear.unknownBaseTypes, ["Unknown Base"]);
      assert.deepEqual(gear.lockedBaseTypes, []);
      assert.equal(gear.changes.some((change: any) => change.baseType === "Legacy Only"), false);

      const jewellery = await bridge.call<any>("getBtm", ["MasterBtmJewellery"]);
      assert.equal(jewellery.changes[0].baseType, "Ring");
      assert.equal(jewellery.changes[0].locked, true);
      assert.deepEqual(jewellery.lockedBaseTypes, ["Ring"]);

      const empty = await bridge.call<any>("getBtm", ["MasterBtmEmpty"]);
      assert.equal(empty.changeCount, 0);
      assert.deepEqual(empty.tiers.map((tier: any) => tier.tier), [0, 1, 2]);
      assert.ok(empty.tiers.every((tier: any) => tier.baseTypes.length === 0));

      const missing = await bridge.call<any>("getBtm", ["MissingBtm"]);
      assert.equal(missing.error.code, "BTM_NOT_FOUND");
    });

    await t.test("validates tier and btm responses in the Node catalog", async () => {
      const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
      const lists = await session.listTierLists();
      assert.equal(lists.tierLists.length, 3);
      assert.equal(lists.tierLists.find((list) => list.tierListId === "1000016")?.label, "Uniques");
      assert.match(lists.revision, /^sha256:/);
      const status = await session.status();
      assert.equal(lists.revision, status.revision);

      const details = await session.getTierList(1000016);
      assert.equal(details.revision.startsWith("sha256:"), true);
      assert.deepEqual(details.lockedItems, ["Diamond", "Ring"]);

      const btms = await session.listBtm();
      assert.equal(btms.btms.find((btm) => btm.btmName === "MasterBtmGear")?.changeCount, 4);
      assert.match(btms.revision, /^sha256:/);
      assert.equal(btms.revision, status.revision);
      const gear = await session.getBtm("MasterBtmGear");
      assert.equal(gear.tierCount, 4);
      assert.equal(gear.catchall, true);
      assert.deepEqual(gear.unknownBaseTypes, ["Unknown Base"]);

      await assert.rejects(() => session.getTierList("missing"), /TIER_LIST_NOT_FOUND/);
      await assert.rejects(() => session.getBtm("MissingBtm"), /BTM_NOT_FOUND/);
    });

    await t.test("returns named errors for missing or malformed page data", async () => {
      await cdp!.evaluate(
        "window.__savedTierListData = gFilterBlade.filterData.tierListData; delete gFilterBlade.filterData.tierListData",
      );
      try {
        const missingTierData = await bridge.call<any>("listTierLists");
        assert.equal(missingTierData.error.code, "FILTERBLADE_NOT_LOADED");
      } finally {
        await cdp!.evaluate("(gFilterBlade.filterData.tierListData = window.__savedTierListData, true)");
      }

      await cdp!.evaluate(
        "window.__savedOptionRaw = gFilterBlade.optionData.inputFile.raw; gFilterBlade.optionData.inputFile.raw = 'BaseTypeMatrix(\"Broken\", \"1.0\", \"Default\", true, [],'",
      );
      try {
        const malformed = await bridge.call<any>("listBtm");
        assert.equal(malformed.error.code, "BTM_DEFINITIONS_UNAVAILABLE");
        assert.ok(malformed.error.details.errors.length > 0);
      } finally {
        await cdp!.evaluate("gFilterBlade.optionData.inputFile.raw = window.__savedOptionRaw");
      }

      await cdp!.evaluate("window.__savedOptionRaw = gFilterBlade.optionData.inputFile.raw; gFilterBlade.optionData.inputFile.raw = ''");
      try {
        const unavailable = await bridge.call<any>("listBtm");
        assert.equal(unavailable.error.code, "BTM_DEFINITIONS_UNAVAILABLE");
      } finally {
        await cdp!.evaluate("gFilterBlade.optionData.inputFile.raw = window.__savedOptionRaw");
      }

      await cdp!.evaluate(
        "window.__savedOptionRaw = gFilterBlade.optionData.inputFile.raw; gFilterBlade.optionData.inputFile.raw = 'BaseTypeMatrix(\"SparseBtm\", \"1.0\", \"Default\", true, [[], [SparseTop]],)'",
      );
      try {
        const sparse = await bridge.call<any>("listBtm");
        assert.equal(sparse.error, undefined);
        const definition = sparse.btms.find((btm: any) => btm.btmName === "SparseBtm");
        assert.equal(definition?.tierCount, 2);
        assert.equal(definition?.catchall, true);
      } finally {
        await cdp!.evaluate("gFilterBlade.optionData.inputFile.raw = window.__savedOptionRaw");
      }
    });
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
