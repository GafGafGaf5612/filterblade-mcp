import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live custom rule lifecycle", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const status = await session.status();
    if (!status.saveLoaded) {
      const result = await bridge.call<any>("applyCustomRuleEdits", [[
        {op: "add", templateBuilderName: "?CUniversalCustomRule", name: "D3 unloaded probe"}
      ], {expectedRevision: status.revision, dryRun: true, idHash: "probe"}]);
      assert.equal(result.error.code, "CUSTOMIZER_NOT_LOADED");
      return;
    }

    const beforeSave = await bridge.call<any>("saveState", []);
    const beforeContent = JSON.stringify(JSON.parse(beforeSave.saveStateContent));
    const rules = await session.listCustomRules();
    const materialized = new Set(rules.rules.map((rule) => rule.entryId));
    const entries = await bridge.call<any>("listEntries", [{}]);
    const template = entries.entries.find((entry: any) => entry.kind === "custom" && !materialized.has(entry.entryId));
    if (!template) {
      console.log("D3 live: no frozen custom template found; skipping loaded add");
      return;
    }

    const created = await session.editCustomRule({
      expectedRevision: status.revision,
      ops: [{op: "add", templateEntryId: template.entryId, name: "D3 Live Test"}],
    });
    const sourceId = created.createdEntryId!;
    let cloneId: string | null = null;
    try {
      const rule = await session.getCustomRule(sourceId);
      assert.equal(rule.name, "D3 Live Test");

      const current = await session.status();
      const clone = await session.editCustomRule({
        expectedRevision: current.revision,
        ops: [{entryId: sourceId, op: "clone", name: "D3 Live Clone"}],
      });
      cloneId = clone.createdEntryId!;
      const cloned = await session.getCustomRule(cloneId);
      assert.equal(cloned.name, "D3 Live Clone");
      assert.equal(cloned.targetWaypoint, rule.targetWaypoint);
      assert.equal(cloned.priority, rule.priority);
      assert.deepEqual(cloned.style, rule.style);
      assert.deepEqual(
        cloned.conditions.map((condition) => ({
          ident: condition.ident,
          identIndex: condition.identIndex,
          operator: condition.operator,
          value: condition.value,
        })),
        rule.conditions.map((condition) => ({
          ident: condition.ident,
          identIndex: condition.identIndex,
          operator: condition.operator,
          value: condition.value,
        })),
      );

      const dryRemove = await session.editCustomRule({
        expectedRevision: (await session.status()).revision,
        dryRun: true,
        ops: [{entryId: cloneId, op: "remove"}],
      });
      assert.equal(dryRemove.dryRun, true);
      assert.equal((await session.getCustomRule(cloneId)).name, "D3 Live Clone");
    } finally {
      for (const entryId of [cloneId, sourceId]) {
        if (!entryId) continue;
        try {
          await session.getCustomRule(entryId);
        } catch {
          continue;
        }
        const current = await session.status();
        await session.editCustomRule({
          expectedRevision: current.revision,
          ops: [{entryId, op: "remove"}],
        });
      }
      await assert.rejects(() => session.getCustomRule(sourceId), /CUSTOM_RULE_NOT_FOUND/);
      if (cloneId) await assert.rejects(() => session.getCustomRule(cloneId), /CUSTOM_RULE_NOT_FOUND/);
      const afterSave = await bridge.call<any>("saveState", []);
      assert.equal(JSON.stringify(JSON.parse(afterSave.saveStateContent)), beforeContent);
    }
  } finally {
    cdp.close();
  }
});
