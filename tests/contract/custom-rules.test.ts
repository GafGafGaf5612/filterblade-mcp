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

test("custom rule read contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-custom-rules-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-custom-rules-project-"));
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
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    await t.test("reports loaded state and loaded counts", async () => {
      const status = await session.status();
      assert.equal(status.saveLoaded, true);
      assert.equal(status.customizerLoaded, true);
      assert.equal(status.customRuleCount, 2);
      assert.equal(status.sectionCount, 3);

      await cdp!.evaluate("window.__testState.saveLoaded = false");
      try {
        const unloaded = await session.status();
        assert.equal(unloaded.saveLoaded, false);
        assert.equal(unloaded.customRuleCount, 0);
        assert.equal(unloaded.sectionCount, 0);
      } finally {
        await cdp!.evaluate("window.__testState.saveLoaded = true");
      }
    });
    await cdp!.evaluate("window.__seedTarget('?CustomRuleA', 'c4.gear')");

    await t.test("lists ready custom rules and excludes templates and tiers", async () => {
      const result = await bridge.call<any>("listCustomRules", [null]);
      assert.match(result.revision, /^sha256:/);
      assert.deepEqual(result.rules.map((rule: any) => rule.entryId), ["?CustomRuleA", "?CustomRuleB"]);
      const rule = result.rules.find((candidate: any) => candidate.entryId === "?CustomRuleA");
      assert.equal(rule.name, "Shared Name");
      assert.equal(rule.active, true);
      assert.equal(rule.frozen, false);
      assert.equal(rule.priority, 6000);
      assert.equal(rule.targetWaypoint, "c4.gear");
      assert.equal(rule.targetSection, "Gear");
      assert.equal(rule.builderName, "?CCustomRule");
      assert.equal(rule.tierListGroup, 1000095);
      assert.equal(rule.conditionCount, 3);
      assert.equal(result.rules.some((candidate: any) => candidate.entryId === "?NameCollision"), false);
      assert.equal(result.rules.some((candidate: any) => candidate.entryId === "?TierRuleANewTier"), false);
      assert.equal(result.rules.some((candidate: any) => candidate.entryId === "?UniquesNewTiersHidden"), false);
      const filtered = await bridge.call<any>("listCustomRules", ["?CustomRuleB"]);
      assert.deepEqual(filtered.rules.map((candidate: any) => candidate.entryId), ["?CustomRuleB"]);
    });

    await t.test("returns duplicate conditions with stable indexes", async () => {
      const detail = await bridge.call<any>("getCustomRule", ["?CustomRuleA"]);
      const mods = detail.conditions.filter((condition: any) => condition.ident === "HasExplicitMod");
      assert.equal(mods.length, 2);
      assert.deepEqual(mods.map((condition: any) => condition.identIndex), [1, 2]);
      assert.deepEqual(mods.map((condition: any) => condition.lineIndex), [2, 3]);
      assert.deepEqual(mods.map((condition: any) => condition.operator), [[">=", 2], [">=", 1]]);
      assert.deepEqual(mods.map((condition: any) => condition.value), [["of War"], ["of Fury"]]);
      assert.ok(detail.conditions.every((condition: any) => condition.kind === "condition"));
      assert.ok(!detail.conditions.some((condition: any) => condition.ident === "SetTextColor"));
      assert.deepEqual(detail.actions.map((action: any) => action.ident), ["Continue"]);
      assert.ok(!detail.conditions.some((condition: any) => condition.ident === "Continue"));
      assert.equal(detail.conditionCount, 3);
      assert.equal(detail.targetWaypoint, "c4.gear");
      assert.equal(detail.targetSection, "Gear");
      assert.equal(detail.priority, 6000);
      assert.equal(detail.styleCombo, "style_1");
      assert.match(detail.raw, /# FilterBlade: Conditional Entry/);
    });

    await t.test("rejects missing, frozen, and unloaded custom rules", async () => {
      const missing = await bridge.call<any>("getCustomRule", ["?Nope"]);
      assert.equal(missing.error.code, "CUSTOM_RULE_NOT_FOUND");
      const frozen = await bridge.call<any>("getCustomRule", ["?NameCollision"]);
      assert.equal(frozen.error.code, "CUSTOM_RULE_NOT_EDITABLE");
      await cdp!.evaluate("window.__testState.saveLoaded = false");
      try {
        const list = await bridge.call<any>("listCustomRules", [null]);
        assert.equal(list.error.code, "CUSTOMIZER_NOT_LOADED");
        const get = await bridge.call<any>("getCustomRule", ["?CustomRuleA"]);
        assert.equal(get.error.code, "CUSTOMIZER_NOT_LOADED");
      } finally {
        await cdp!.evaluate("window.__testState.saveLoaded = true");
      }
    });
    await t.test("lists waypoint sections and separates orphan comments", async () => {
      const result = await bridge.call<any>("listSections");
      assert.match(result.revision, /^sha256:/);
      assert.equal(result.sections.length, 3);
      const start = result.sections.find((section: any) => section.id === "c0.start");
      assert.deepEqual(start, {
        id: "c0.start",
        name: "Start",
        shortName: "Start",
        internalOrder: 1,
        entryId: "c0.start",
        tags: ["Start", "c0", "st"],
        capabilities: ["read"]
      });
      const gear = result.sections.find((section: any) => section.id === "c4.gear");
      assert.deepEqual(gear, {
        id: "c4.gear",
        name: "Gear",
        shortName: "Gear",
        internalOrder: 2,
        entryId: "c4.gear",
        tags: ["Gear", "c4", "ge"],
        capabilities: ["read"]
      });
      const comment = result.sections.find((section: any) => section.id === "c6.comment");
      assert.deepEqual(comment, {
        id: "c6.comment",
        name: "Comment Section",
        shortName: "Comment",
        internalOrder: 3,
        entryId: "comment:0",
        tags: ["Comment Section", "c6", "co"],
        capabilities: ["read"]
      });
      assert.deepEqual(result.orphans, []);

      await cdp!.evaluate("window.__addOrphanSection()");
      try {
        const withOrphan = await bridge.call<any>("listSections");
        assert.equal(withOrphan.sections.length, 3);
        assert.equal(withOrphan.orphans.length, 1);
        assert.deepEqual(withOrphan.orphans[0], {
          id: "comment:orphan",
          name: "Orphan",
          shortName: "",
          internalOrder: null,
          entryId: "comment:orphan",
          tags: ["Orphan", "c9", "or"],
          capabilities: ["read"]
        });
        assert.ok(!withOrphan.sections.some((section: any) => section.id === "comment:orphan"));
      } finally {
        await cdp!.evaluate("window.__removeOrphanSection()");
      }

      const unloaded = await (async () => {
        await cdp!.evaluate("window.__testState.saveLoaded = false");
        try { return await bridge.call<any>("listSections"); }
        finally { await cdp!.evaluate("window.__testState.saveLoaded = true"); }
      })();
      assert.equal(unloaded.error.code, "CUSTOMIZER_NOT_LOADED");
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
