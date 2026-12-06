import test from "node:test";
import assert from "node:assert/strict";
import {readFile, rm, writeFile} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {parseCsv, toCsv} from "../../src/filterblade/csv.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live tier-list and BTM CSV export/import dry-run", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const tierCsv = path.join(projectRoot, "state", "live-tier-list.csv");
  const tierModified = path.join(projectRoot, "state", "live-tier-list-modified.csv");
  const btmCsv = path.join(projectRoot, "state", "live-btm.csv");
  const btmModified = path.join(projectRoot, "state", "live-btm-modified.csv");
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const tiers = await session.listTierLists();
    const tier = tiers.tierLists[0];
    assert.ok(tier != null);
    const tierDetails = await session.getTierList(tier.tierListId);
    const tierExport = await session.exportTierListCsv({
      tierListId: tier.tierListId,
      path: "state/live-tier-list.csv",
    });
    assert.ok(tierExport.bytes > 0);
    const tierRows = parseCsv(await readFile(tierExport.path, "utf8"));
    const tierIndex = tierRows[0].indexOf("tier");
    const tierValues = [...new Set(tierDetails.entries.map((entry) => entry.tier))];
    const firstTier = tierRows[1] ? tierRows[1][tierIndex] : null;
    const otherTier = tierValues.find((value) => value !== firstTier) ?? firstTier;
    if (tierRows[1] && otherTier != null) {
      tierRows[1][tierIndex] = otherTier;
      await writeFile(tierModified, toCsv(tierRows), "utf8");
      const tierDry = await session.importTierListCsv({
        tierListId: tier.tierListId,
        path: "state/live-tier-list-modified.csv",
        expectedRevision: tierDetails.revision,
        dryRun: true,
      });
      assert.equal(tierDry.dryRun, true);
    }

    const btms = await session.listBtm();
    const btm = btms.btms.find((candidate) => candidate.changeCount > 0) ?? btms.btms[0];
    assert.ok(btm != null);
    const btmDetails = await session.getBtm(btm.btmName, true);
    const btmExport = await session.exportBtmCsv({btmName: btm.btmName, path: "state/live-btm.csv"});
    assert.ok(btmExport.bytes > 0);
    const btmRows = parseCsv(await readFile(btmExport.path, "utf8"));
    const btmTierIndex = btmRows[0].indexOf("tier");
    const btmTiers = [...new Set((btmDetails.assignments ?? []).map((assignment) => String(assignment.tier)))];
    const firstBtmTier = btmRows[1] ? btmRows[1][btmTierIndex] : null;
    const otherBtmTier = btmTiers.find((value) => value !== firstBtmTier) ?? firstBtmTier;
    if (btmRows[1] && otherBtmTier != null) {
      btmRows[1][btmTierIndex] = otherBtmTier;
      await writeFile(btmModified, toCsv(btmRows), "utf8");
      const btmDry = await session.importBtmCsv({
        btmName: btm.btmName,
        path: "state/live-btm-modified.csv",
        expectedRevision: btmDetails.revision,
        dryRun: true,
      });
      assert.equal(btmDry.dryRun, true);
    }
  } finally {
    await cdp.close();
    for (const file of [tierCsv, tierModified, btmCsv, btmModified]) await rm(file, {force: true});
  }
});
