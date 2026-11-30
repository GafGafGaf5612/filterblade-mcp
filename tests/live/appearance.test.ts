import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {revisionOf} from "../../src/core/revision.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live appearance writes", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));

    const before = await session.status();
    const beforeState = await session.getState() as {saveStateContent: string};
    const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
    const rule = (await session.listRules({query: "S - 1+ divine", limit: 10})).rules.find(
      (candidate) => candidate.id === "Uniques Tier 1",
    );
    assert.ok(rule, "Uniques Tier 1");
    const original = await session.getEntry(rule.entryId);

    const options = await session.appearanceOptions();
    assert.ok(options.sounds.length > 0);
    assert.ok(options.soundTypes.some((entry) => entry.ident === "PlayAlertSoundPositional"));
    assert.ok(options.effectColors.includes("White"));
    assert.ok(options.minimap.shapes.includes("Circle"));
    assert.ok(options.styleCombos.some((combo) => combo.id === "gold_pilehuge"));

    const stamp = Date.now();
    let mutated = false;
    let restoreError: unknown = null;
    try {
      const style = {
        sound: {ident: "PlayAlertSoundPositional" as const, id: 6, volume: 154},
        effect: {color: "White", temp: true},
        minimap: {size: 2, color: "White", shape: "Circle"},
        disableDropSound: true,
      };
      const current = await session.status();
      mutated = true;
      const dry = await session.editRules({
        expectedRevision: current.revision,
        dryRun: true,
        edits: [{entryId: rule.entryId, style}],
      });
      for (const property of ["sound", "effect", "minimap", "disableDropSound"]) {
        assert.ok(dry.changes.some((change) => change.property === property), property);
      }

      const applied = await session.editRules({
        expectedRevision: (await session.status()).revision,
        idempotencyKey: `live-appearance-${stamp}-apply`,
        edits: [{entryId: rule.entryId, style}],
      });
      assert.ok(applied.changes.length >= 4);
      const detail = await session.getEntry(rule.entryId);
      assert.deepEqual(detail.sound, {ident: "PlayAlertSoundPositional", id: "6", volume: 154});
      assert.deepEqual(detail.effect, {color: "White", temp: true});
      assert.deepEqual(detail.minimap, {size: 2, color: "White", shape: "Circle"});
      assert.equal(detail.disableDropSound, true);

      const cleared = await session.editRules({
        expectedRevision: (await session.status()).revision,
        idempotencyKey: `live-appearance-${stamp}-clear`,
        edits: [{
          entryId: rule.entryId,
          style: {
            textColor: null,
            fontSize: null,
            sound: null,
            effect: null,
            minimap: null,
            disableDropSound: null,
          },
        }],
      });
      assert.ok(cleared.changes.some((change) => change.property === "sound" && change.to === null));
      const clean = await session.getEntry(rule.entryId);
      assert.equal(clean.sound, null);
      assert.equal(clean.effect, null);
      assert.equal(clean.minimap, null);
      assert.equal(clean.disableDropSound, null);
      assert.equal(clean.style.textColor, null);
      assert.equal(clean.style.fontSize, null);

      const setCombo = await session.editRules({
        expectedRevision: (await session.status()).revision,
        idempotencyKey: `live-appearance-${stamp}-combo-set`,
        edits: [{entryId: rule.entryId, style: {styleCombo: "gold_pilehuge"}}],
      });
      assert.ok(
        setCombo.changes.some(
          (change) => change.property === "styleCombo" && change.to === "gold_pilehuge",
        ),
      );
      assert.equal((await session.getEntry(rule.entryId)).styleCombo, "gold_pilehuge");

      const clearCombo = await session.editRules({
        expectedRevision: (await session.status()).revision,
        idempotencyKey: `live-appearance-${stamp}-combo-clear`,
        edits: [{entryId: rule.entryId, style: {styleCombo: null}}],
      });
      assert.ok(
        clearCombo.changes.some((change) => change.property === "styleCombo" && change.to === null),
      );
      assert.equal((await session.getEntry(rule.entryId)).styleCombo, null);
    } finally {
      if (mutated) {
        try {
          const snapshots = await session.listSnapshots(200);
          const targetSnapshot = snapshots.find(
            (snapshot) => snapshot.label === "pre-edit" && snapshot.revision === before.revision,
          )?.id;
          if (!targetSnapshot) throw new Error("no pre-edit snapshot for the live appearance test");
          await session.revert(
            targetSnapshot,
            (await session.status()).revision,
            `live-appearance-${stamp}-restore`,
          );
        } catch (error) {
          restoreError = error;
        }
      }
    }

    const restored = await session.getState() as {saveStateContent: string};
    assert.equal(
      revisionOf(JSON.parse(restored.saveStateContent)),
      beforeContent,
      `live state was not restored: ${String(restoreError ?? "content mismatch")}`,
    );
    const restoredEntry = await session.getEntry(rule.entryId);
    assert.deepEqual(restoredEntry.sound, original.sound);
    assert.deepEqual(restoredEntry.effect, original.effect);
    assert.deepEqual(restoredEntry.minimap, original.minimap);
    assert.equal(restoredEntry.disableDropSound, original.disableDropSound);
    assert.equal(restoredEntry.styleCombo, original.styleCombo);
  } finally {
    cdp.close();
  }
});
