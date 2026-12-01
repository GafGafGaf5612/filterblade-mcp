import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live custom rule and section reads", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const status = await session.status();
    if (!status.customizerLoaded) {
      const list = await bridge.call<any>("listCustomRules", [null]);
      assert.equal(list.error.code, "CUSTOMIZER_NOT_LOADED");
      return;
    }
    const rules = await session.listCustomRules();
    assert.match(rules.revision, /^sha256:/);
    assert.ok(rules.rules.length > 0);
    const first = rules.rules[0];
    const detail = await session.getCustomRule(first.entryId);
    assert.equal(detail.entryId, first.entryId);
    assert.match(detail.raw, /FilterBlade|Show|Hide/);
    const sections = await session.listSections();
    assert.ok(sections.sections.length > 0);
    assert.match(sections.revision, /^sha256:/);
  } finally {
    cdp.close();
  }
});
