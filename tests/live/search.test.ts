import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live preview, rule search, base-type lookup, and doctor", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));

    const preview = await session.previewFilter({limit: 25});
    assert.ok(preview.files.length > 0);
    assert.ok(preview.files[0]!.totalLines > 0);
    assert.ok(preview.files[0]!.text.length > 0);

    const search = await session.searchRules({query: "Uniques", limit: 5});
    assert.ok(search.total > 0);
    assert.ok(search.rules.length <= 5);

    const history = await session.getRuleHistory(String(search.rules[0]!.entryId), 5);
    assert.equal(history.entryId, String(search.rules[0]!.entryId));
    assert.ok(Array.isArray(history.history));
    assert.ok(history.scanned >= 1);

    const found = await session.findBaseType("Chaos Orb");
    assert.equal(found.baseType, "Chaos Orb");
    assert.ok(Array.isArray(found.rules));
    assert.ok(Array.isArray(found.tierLists));
    assert.ok(Array.isArray(found.btmLayers));

    const doctor = await session.doctor();
    assert.ok(Array.isArray(doctor.checks));
    assert.ok(doctor.checks.some((check) => check.name === "browser"));
    assert.ok(doctor.checks.some((check) => check.name === "journal"));

    const presets = await session.listPresets({
      scope: "my",
      limit: 3,
      offset: 0,
    });
    assert.ok(Array.isArray(presets.presets));
  } finally {
    await cdp.close();
  }
});
