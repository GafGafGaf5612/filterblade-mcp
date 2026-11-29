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

test("live entry read model", {skip: !live}, async (t) => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const initial = await session.status();
    const current = await session.listEntries({limit: 1});
    assert.ok(current.total > 0);
    for (const kind of ["custom", "tier", "section"] as const) {
      const page = await session.listEntries({kind, limit: 1});
      if (page.total === 0) continue;
      const details = await session.getEntry(page.entries[0]!.entryId);
      assert.ok(details.conditions.every((condition) =>
        typeof condition.ident === "string" && !["Show", "Hide", "ShowHide"].includes(condition.ident),
      ));
    }
    await session.loadState(FIXTURE, initial.revision, {allowBaseMismatch: true});

    await t.test("catalogs the golden fixture and resolves a real rule", async () => {
      const catalog = await session.listEntries({kind: "catalog", limit: 100});
      assert.ok(catalog.total >= 501);
      assert.equal(catalog.entries.length, 100);
      assert.ok(catalog.entries.every((entry) => entry.kind === "catalog"));
      assert.ok(catalog.entries.some((entry) => entry.styleCombo != null));

      const resolved = await session.resolveEntry("Uniques Tier 1");
      assert.equal(resolved.ambiguous, false);
      assert.ok(resolved.matches[0]?.entryId);
      assert.equal(resolved.matches[0]?.name, "Uniques Tier 1");

      const details = await session.getEntry(resolved.matches[0]!.entryId);
      assert.ok(details.conditions.some((condition) => condition.ident === "Rarity"));
      assert.match(details.raw, /Rarity/);
    });
  } finally {
    cdp.close();
  }
});
