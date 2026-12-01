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

test("editor contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-editor-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-editor-project-"));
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
    const store = new StateStore(projectRoot);
    const session = new FilterBladeSession(bridge, store);

    await t.test("changes a rule color and returns a friendly diff", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(255, 215, 0)"}}],
      });
      assert.equal(result.dryRun, false);
      assert.equal(result.changes[0]?.property, "textColor");
      assert.equal(result.changes[0]?.ruleId, "Uniques Tier 1");
      assert.equal(result.changes[0]?.from, "rgb(255, 0, 0)");
      assert.notEqual(result.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
      assert.equal(rule.hasDelta, true);
      const deltas = await session.listRules({hasDelta: true});
      assert.ok(deltas.rules.some((entry) => entry.id === "Uniques Tier 1"));
    });

    await t.test("rejects a stale revision and records a human snapshot", async () => {
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: "sha256:stale",
            edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
          }),
        /STATE_CHANGED/,
      );
      const snapshots = await store.listSnapshots();
      assert.ok(snapshots.some((snapshot) => snapshot.label.startsWith("human@")));
    });

    await t.test("rejects an inactive rule by default", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: current.revision,
            edits: [{id: "Uniques Tier 3", visibility: "Hide"}],
          }),
        /RULE_INACTIVE/,
      );
    });

    await t.test("dryRun restores the original revision", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        dryRun: true,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
      });
      assert.equal(result.dryRun, true);
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
    });

    await t.test("a missing rule aborts the batch before any change", async () => {
      const before = await session.status();
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: before.revision,
            edits: [
              {id: "Uniques Tier 1", visibility: "Hide"},
              {id: "Missing Rule", visibility: "Hide"},
            ],
          }),
        /RULE_NOT_FOUND/,
      );
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.showHide, "Show");
    });

    await t.test("an edit exception rolls back the whole batch", async () => {
      const before = await session.status();
      await cdp!.evaluate('window.__testState.failOnRuleId = "Gold Pile: Medium"');
      try {
        await assert.rejects(
          () =>
            session.editRules({
              expectedRevision: before.revision,
              edits: [
                {id: "Uniques Tier 1", style: {borderColor: "rgb(9, 9, 9)"}},
                {id: "Gold Pile: Medium", style: {backgroundColor: "rgb(9, 9, 9)"}},
              ],
            }),
          /EDIT_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.failOnRuleId = null");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.borderColor, "rgb(255, 0, 0)");
    });

    await t.test("postcondition failure rolls back", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.badPostcondition = true");
      try {
        await assert.rejects(
          () =>
            session.editRules({
              expectedRevision: before.revision,
              edits: [{id: "Uniques Tier 1", style: {borderColor: "rgb(9, 9, 9)"}}],
            }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.badPostcondition = false");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.borderColor, "rgb(255, 0, 0)");
    });

    await t.test("show/hide is a visibility diff", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", visibility: "Hide"}],
      });
      assert.ok(result.changes.some((change) => change.property === "visibility" && change.to === "Hide"));
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.showHide, "Hide");
    });

    await t.test("an idempotency key replays the first edit result", async () => {
      const before = await session.status();
      assert.equal(before.pendingOperation, null);
      assert.equal(before.recoveryRequired, false);
      const input = {
        expectedRevision: before.revision,
        idempotencyKey: "contract-key-1",
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(7, 8, 9)"}}],
      };
      const first = await session.editRules(input);
      assert.ok(first.operationId);
      const afterFirst = await session.status();
      const second = await session.editRules({
        ...input,
        expectedRevision: afterFirst.revision,
      });
      assert.equal(second.operationId, first.operationId);
      assert.equal(second.revision, first.revision);
      assert.equal((await session.status()).revision, afterFirst.revision);
    });

    await t.test("reusing a key with a different payload fails", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          idempotencyKey: "contract-key-1",
          edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(9, 9, 9)"}}],
        }),
        /IDEMPOTENCY_KEY_REUSED/,
      );
    });

    await t.test("edits and clears appearance by entryId", async () => {
      const before = await session.status();
      const style = {
        sound: {ident: "PlayAlertSoundPositional" as const, id: 6, volume: 154},
        effect: {color: "White", temp: true},
        minimap: {size: 2, color: "White", shape: "Circle"},
        disableDropSound: true,
      };
      const dry = await session.editRules({
        expectedRevision: before.revision,
        dryRun: true,
        edits: [{entryId: 355, style}],
      });
      assert.equal(dry.dryRun, true);
      for (const property of ["sound", "effect", "minimap", "disableDropSound"]) {
        assert.ok(dry.changes.some((change) => change.property === property), property);
      }

      const current = await session.status();
      const applied = await session.editRules({
        expectedRevision: current.revision,
        edits: [{entryId: 355, style}],
      });
      assert.ok(applied.changes.length >= 4);
      const detail = await session.getEntry(355);
      assert.deepEqual(detail.sound, {ident: "PlayAlertSoundPositional", id: "6", volume: 154});
      assert.deepEqual(detail.effect, {color: "White", temp: true});
      assert.deepEqual(detail.minimap, {size: 2, color: "White", shape: "Circle"});
      assert.equal(detail.disableDropSound, true);

      const after = await session.status();
      const cleared = await session.editRules({
        expectedRevision: after.revision,
        edits: [{
          entryId: 355,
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
      const clean = await session.getEntry(355);
      assert.equal(clean.sound, null, `clean.sound=${JSON.stringify(clean.sound)}`);
      assert.equal(clean.effect, null, `clean.effect=${JSON.stringify(clean.effect)}`);
      assert.equal(clean.minimap, null, `clean.minimap=${JSON.stringify(clean.minimap)}`);
      assert.equal(clean.disableDropSound, null, `clean.disableDropSound=${JSON.stringify(clean.disableDropSound)}`);
      assert.equal(clean.style.textColor, null, `clean.textColor=${JSON.stringify(clean.style.textColor)}`);
      assert.equal(clean.style.fontSize, null, `clean.fontSize=${JSON.stringify(clean.style.fontSize)}`);
    });

    await t.test("accepts custom and community sounds", async () => {
      const custom = await session.editRules({
        expectedRevision: (await session.status()).revision,
        edits: [{
          entryId: 355,
          style: {sound: {ident: "CustomAlertSound", id: "my_custom.ogg", volume: 100}},
        }],
      });
      assert.ok(custom.changes.some((change) => change.property === "sound"));
      assert.deepEqual((await session.getEntry(355)).sound, {
        ident: "CustomAlertSound",
        id: "my_custom.ogg",
        volume: 100,
      });

      const community = await session.editRules({
        expectedRevision: (await session.status()).revision,
        edits: [{
          entryId: 355,
          style: {sound: {ident: "CommunitySound", id: "Maven_ah1.ogg", volume: 100}},
        }],
      });
      assert.ok(community.changes.some((change) => change.property === "sound"));
      assert.deepEqual((await session.getEntry(355)).sound, {
        ident: "CommunitySound",
        id: "Maven_ah1.ogg",
        volume: 100,
      });

      await session.editRules({
        expectedRevision: (await session.status()).revision,
        edits: [{entryId: 355, style: {sound: null}}],
      });
      assert.equal((await session.getEntry(355)).sound, null);
    });

    await t.test("sets and clears a style combo", async () => {
      const before = await session.status();
      const set = await session.editRules({
        expectedRevision: before.revision,
        edits: [{entryId: "355", style: {styleCombo: "gold_pilehuge"}}],
      });
      assert.ok(
        set.changes.some((change) => change.property === "styleCombo" && change.to === "gold_pilehuge"),
      );
      assert.equal((await session.getEntry("355")).styleCombo, "gold_pilehuge");

      const after = await session.status();
      const cleared = await session.editRules({
        expectedRevision: after.revision,
        edits: [{entryId: "355", style: {styleCombo: null}}],
      });
      assert.ok(cleared.changes.some((change) => change.property === "styleCombo" && change.to === null));
      assert.equal((await session.getEntry("355")).styleCombo, null);
    });

    await t.test("requires detaching a style combo before individual edits", async () => {
      const start = await session.status();
      await session.editRules({
        expectedRevision: start.revision,
        edits: [{entryId: "355", style: {styleCombo: "gold_pilehuge"}}],
      });

      const active = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: active.revision,
          edits: [{entryId: "355", style: {textColor: "rgb(1, 2, 3)"}}],
        }),
        /STYLE_COMBO_ACTIVE/,
      );
      assert.equal((await session.status()).revision, active.revision);

      const detached = await session.editRules({
        expectedRevision: active.revision,
        edits: [{entryId: "355", style: {styleCombo: null, textColor: "rgb(1, 2, 3)"}}],
      });
      assert.ok(
        detached.changes.some((change) => change.property === "styleCombo" && change.to === null),
      );
      const entry = await session.getEntry("355");
      assert.equal(entry.styleCombo, null);
      assert.equal(entry.style.textColor, "rgb(1, 2, 3)");

      const restore = await session.status();
      await session.editRules({
        expectedRevision: restore.revision,
        edits: [{entryId: "355", style: {textColor: null}}],
      });
    });

    await t.test("rejects a style combo mixed with individual fields", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: "355", style: {styleCombo: "gold_pilehuge", textColor: "rgb(1, 2, 3)"}}],
        }),
        /STYLE_COMBO_CONFLICT/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("rejects an unknown style combo", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: "355", style: {styleCombo: "missing_combo"}}],
        }),
        /STYLE_COMBO_NOT_FOUND/,
      );
    });

    await t.test("edits appearance on a custom conditional rule", async () => {
      const before = await session.status();
      const otherBefore = await session.getCustomRule("?CustomRuleA");
      const result = await session.editRules({
        expectedRevision: before.revision,
        edits: [{entryId: "?CustomRuleB", style: {textColor: "rgb(1, 2, 3)", borderColor: "rgb(4, 5, 6)"}, visibility: "Hide"}],
      });
      assert.equal(result.dryRun, false);
      assert.deepEqual(result.changes.map((change) => change.property).sort(), ["borderColor", "textColor", "visibility"]);
      const rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.style.textColor, "rgb(1, 2, 3)");
      assert.equal(rule.style.borderColor, "rgb(4, 5, 6)");
      assert.equal(rule.showHide, "Hide");
      const other = await session.getCustomRule("?CustomRuleA");
      assert.deepEqual(other.style, otherBefore.style);
      assert.equal(other.showHide, otherBefore.showHide);
      assert.deepEqual(other.conditions, otherBefore.conditions);
    });

    await t.test("dry runs custom appearance without changing the rule", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleB");
      const result = await session.editRules({
        expectedRevision: before.revision,
        dryRun: true,
        edits: [{entryId: "?CustomRuleB", style: {textColor: "rgb(9, 9, 9)"}}],
      });
      assert.equal(result.dryRun, true);
      assert.equal((await session.status()).revision, before.revision);
      assert.deepEqual(await session.getCustomRule("?CustomRuleB"), beforeRule);
    });

    await t.test("rejects appearance edits on frozen, tier, and section entries", async () => {
      const current = await session.status();
      for (const entryId of ["?NameCollision", "?TierRuleANewTier", "c4.gear"]) {
        await assert.rejects(
          () => session.editRules({expectedRevision: current.revision, edits: [{entryId, visibility: "Hide"}]}),
          /RULE_NOT_EDITABLE/,
        );
      }
    });

    await t.test("rejects a tier entryId", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: "?TierRuleANewTier", style: {textColor: "rgb(1, 2, 3)"}}],
        }),
        /RULE_NOT_EDITABLE/,
      );
    });

    await t.test("rejects an entryId mismatch", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{id: "Uniques Tier 1", entryId: "900", style: {textColor: "rgb(1, 2, 3)"}}],
        }),
        /RULE_MISMATCH/,
      );
    });

    await t.test("rejects an edit without a target", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{}],
        }),
        /EDIT_TARGET_REQUIRED/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("rejects duplicate targets in one batch", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [
            {entryId: 355, style: {textColor: "rgb(1, 2, 3)"}},
            {entryId: "355", visibility: "Hide"},
          ],
        }),
        /DUPLICATE_TARGET/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("rejects invalid appearance values", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: 355, style: {sound: {ident: "PlayAlertSound", id: 999, volume: 100}}}],
        }),
        /APPEARANCE_VALUE_INVALID/,
      );
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: 355, style: {effect: {color: "NotAColor"}}}],
        }),
        /APPEARANCE_VALUE_INVALID/,
      );
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: 355, style: {minimap: {size: 2, color: "White", shape: "NotAShape"}}}],
        }),
        /APPEARANCE_VALUE_INVALID/,
      );
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          edits: [{entryId: 355, style: {sound: {ident: "CustomAlertSound", id: "bad\nname", volume: 100}}}],
        }),
        /APPEARANCE_VALUE_INVALID/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("lists appearance options", async () => {
      const options = await session.appearanceOptions();
      assert.match(options.revision, /^sha256:/);
      assert.ok(options.soundTypes.some((entry) => entry.ident === "PlayAlertSound"));
      assert.ok(options.sounds.some((entry) => entry.id === "1"));
      assert.ok(options.communitySounds.includes("Maven_ah1.ogg"));
      assert.ok(options.effectColors.includes("White"));
      assert.ok(options.minimap.sizes.some((entry) => entry.value === 2));
      assert.ok(options.minimap.shapes.includes("Circle"));
      assert.ok(options.styleCombos.some((entry) => entry.id === "gold_pilehuge"));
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
