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

async function killChrome(pid: number, profile: string): Promise<void> {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {stdio: "ignore"});
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // already gone
  }
  if (process.platform === "win32") {
    const script = [
      "$p=$env:FB_KILL_PROFILE;",
      "for($i=0;$i -lt 50;$i++){",
      "$c=Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like ('*'+$p+'*') };",
      "if(-not $c){break};",
      "$c | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };",
      "Start-Sleep -Milliseconds 100",
      "}",
    ].join(" ");
    try {
      execFileSync("powershell", ["-NoProfile", "-Command", script], {
        stdio: "ignore",
        env: {...process.env, FB_KILL_PROFILE: profile},
      });
    } catch {
      // best effort: the profile may already be released
    }
  }
}

test("custom rule edit contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-custom-edits-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-custom-edits-project-"));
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

    await t.test("dry runs rename, target, and priority without changing the revision", async () => {
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        dryRun: true,
        ops: [
          {entryId: "?CustomRuleA", op: "rename", name: "Renamed A"},
          {entryId: "?CustomRuleA", op: "setTarget", waypointId: "c0.start"},
          {entryId: "?CustomRuleA", op: "setPriority", priority: 5000},
        ],
      });
      assert.equal(result.dryRun, true);
      assert.deepEqual(result.changes.map((change) => change.property), ["name", "target", "priority"]);
      assert.equal((await session.status()).revision, before.revision);
      const rule = await session.getCustomRule("?CustomRuleA");
      assert.equal(rule.name, "Shared Name");
      assert.equal(rule.targetWaypoint, "c4.gear");
      assert.equal(rule.priority, 6000);
    });

    await t.test("applies rename, target, and priority and preserves conditions", async () => {
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [
          {entryId: "?CustomRuleA", op: "rename", name: "Renamed A"},
          {entryId: "?CustomRuleA", op: "setTarget", waypointId: "c0.start"},
          {entryId: "?CustomRuleA", op: "setPriority", priority: 5000},
        ],
      });
      assert.equal(result.dryRun, false);
      assert.notEqual(result.revision, before.revision);
      const rule = await session.getCustomRule("?CustomRuleA");
      assert.equal(rule.name, "Renamed A");
      assert.equal(rule.targetWaypoint, "c0.start");
      assert.equal(rule.targetSection, "Start");
      assert.equal(rule.priority, 5000);
      assert.equal(rule.conditions.length, 3);
      const other = await session.getCustomRule("?CustomRuleB");
      assert.equal(other.name, "Shared Name");
      assert.equal(other.priority, 5900);
    });

    await t.test("rejects a stale revision and records a human snapshot", async () => {
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: "sha256:stale",
            ops: [{entryId: "?CustomRuleA", op: "rename", name: "Stale"}],
          }),
        /STATE_CHANGED/,
      );
      const snapshots = await store.listSnapshots();
      assert.ok(snapshots.some((snapshot) => snapshot.label.startsWith("human@")));
    });

    await t.test("rejects unknown waypoint, non-custom entries, and unknown entries", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: current.revision,
            ops: [{entryId: "?CustomRuleA", op: "setTarget", waypointId: "missing"}],
          }),
        /WAYPOINT_NOT_FOUND/,
      );
      for (const entryId of ["?NameCollision", "?TierRuleANewTier", "c4.gear"]) {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: current.revision,
              ops: [{entryId, op: "rename", name: "Nope"}],
            }),
          /CUSTOM_RULE_NOT_EDITABLE/,
        );
      }
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: current.revision,
            ops: [{entryId: "?Missing", op: "rename", name: "Nope"}],
          }),
        /CUSTOM_RULE_NOT_FOUND/,
      );
    });

    await t.test("rejects an unloaded customizer", async () => {
      const current = await session.status();
      await cdp!.evaluate("window.__testState.saveLoaded = false");
      try {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: current.revision,
              ops: [{entryId: "?CustomRuleA", op: "rename", name: "Nope"}],
            }),
          /CUSTOMIZER_NOT_LOADED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.saveLoaded = true");
      }
    });

    await t.test("requires ops", async () => {
      const current = await session.status();
      await assert.rejects(
        () => session.editCustomRule({expectedRevision: current.revision, ops: []}),
        /OPS_REQUIRED/,
      );
    });

    await t.test("restores the revision after a postcondition failure", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.failCustomPostcondition = true");
      try {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: before.revision,
              ops: [{entryId: "?CustomRuleA", op: "rename", name: "Broken"}],
            }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.failCustomPostcondition = false");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getCustomRule("?CustomRuleA");
      assert.equal(rule.name, "Renamed A");
    });
    await t.test("updates the second duplicate ItemLevel line by identIndex", async () => {
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, operator: "<=", value: 90}],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      const lines = rule.conditions.filter((condition) => condition.ident === "ItemLevel");
      assert.deepEqual(lines.map((line) => line.identIndex), [1, 2]);
      assert.deepEqual(lines.map((line) => line.operator), [">=", "<="]);
      assert.deepEqual(lines.map((line) => line.value), [80, 90]);
      assert.equal(result.changes[0]?.identIndex, 2);
    });

    await t.test("adds and removes an AreaLevel condition", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "AreaLevel", operator: ">=", value: 75}],
      });
      let rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.filter((condition) => condition.ident === "AreaLevel").length, 1);
      const current = await session.status();
      await session.editCustomRule({
        expectedRevision: current.revision,
        ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "AreaLevel", identIndex: 1}],
      });
      rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.some((condition) => condition.ident === "AreaLevel"), false);
    });

    await t.test("sets and removes a boolean condition", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "Corrupted", value: true}],
      });
      let rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.find((condition) => condition.ident === "Corrupted")?.value, "True");
      const current = await session.status();
      await session.editCustomRule({
        expectedRevision: current.revision,
        ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "Corrupted", identIndex: 1}],
      });
      rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.some((condition) => condition.ident === "Corrupted"), false);
    });

    await t.test("rejects ambiguous, non-editable, and invalid conditions", async () => {
      const current = await session.status();
      const cases: Array<{ops: unknown[]; error: RegExp}> = [
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", value: 85}],
          error: /CONDITION_INDEX_REQUIRED/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, lineIndex: 99, value: 85}],
          error: /CONDITION_INDEX_INVALID/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "Continue", value: true}],
          error: /CONDITION_NOT_EDITABLE/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "SetTextColor", value: "red"}],
          error: /CONDITION_NOT_EDITABLE/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, value: "abc"}],
          error: /CONDITION_VALUE_INVALID/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, operator: "??", value: 85}],
          error: /CONDITION_OPERATOR_INVALID/,
        },
      ];
      for (const item of cases) {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: current.revision,
              ops: item.ops as never,
            }),
          item.error,
        );
      }
    });

    await t.test("dry runs a scalar condition without changing the rule", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleB");
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        dryRun: true,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, operator: "<=", value: 95}],
      });
      assert.equal(result.dryRun, true);
      assert.equal((await session.status()).revision, before.revision);
      assert.deepEqual(await session.getCustomRule("?CustomRuleB"), beforeRule);
    });
    await t.test("updates a list condition with added and removed values", async () => {
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: ["Vile Robe", "Sleek Jacket"]}],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      const base = rule.conditions.find((condition) => condition.ident === "BaseType");
      assert.deepEqual(base?.value, ["Vile Robe", "Sleek Jacket"]);
      assert.deepEqual(result.changes[0]?.from, ["Vile Robe"]);
      assert.deepEqual(result.changes[0]?.to, ["Vile Robe", "Sleek Jacket"]);
    });

    await t.test("edits the second duplicate HasExplicitMod line without touching the first", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "HasExplicitMod", identIndex: 2, operator: [">=", 2], value: ["of Fury", "of Rage"]}],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      const mods = rule.conditions.filter((condition) => condition.ident === "HasExplicitMod");
      assert.deepEqual(mods.map((mod) => mod.identIndex), [1, 2]);
      assert.deepEqual(mods.map((mod) => mod.value), [["of War"], ["of Fury", "of Rage"]]);
      assert.deepEqual(mods.map((mod) => mod.operator), [[">=", 2], [">=", 2]]);
    });

    await t.test("removes a list condition with a wildcard change", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleB");
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "Class", identIndex: 1}],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.some((condition) => condition.ident === "Class"), false);
      assert.equal(rule.conditionCount, beforeRule.conditionCount - 1);
    });

    await t.test("rejects invalid list condition values and operators", async () => {
      const current = await session.status();
      const cases: Array<{ops: unknown[]; error: RegExp}> = [
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: []}],
          error: /CONDITION_VALUE_INVALID/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: ["Ring", "Ring"]}],
          error: /CONDITION_VALUE_INVALID/,
        },
        {
          ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "HasExplicitMod", identIndex: 2, operator: [">=", -1], value: ["of Fury"]}],
          error: /CONDITION_OPERATOR_INVALID/,
        },
      ];
      for (const item of cases) {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: current.revision,
              ops: item.ops as never,
            }),
          item.error,
        );
      }
    });

    await t.test("dry runs a list condition without changing the rule", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleB");
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        dryRun: true,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: ["Sleek Jacket"]}],
      });
      assert.equal(result.dryRun, true);
      assert.equal((await session.status()).revision, before.revision);
      assert.deepEqual(await session.getCustomRule("?CustomRuleB"), beforeRule);
    });
    await t.test("batch removes duplicate occurrences in descending order", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleB");
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [
          {entryId: "?CustomRuleB", op: "removeCondition", ident: "ItemLevel", identIndex: 1},
          {entryId: "?CustomRuleB", op: "removeCondition", ident: "ItemLevel", identIndex: 2},
        ],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.conditions.some((condition) => condition.ident === "ItemLevel"), false);
      assert.equal(rule.conditionCount, beforeRule.conditionCount - 2);
      assert.equal(result.changes.length, 2);
    });

    await t.test("sets one duplicate and removes another in one batch", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [
          {entryId: "?CustomRuleB", op: "removeCondition", ident: "HasExplicitMod", identIndex: 1},
          {entryId: "?CustomRuleB", op: "setCondition", ident: "HasExplicitMod", identIndex: 2, operator: [">=", 1], value: ["of Fury"]},
        ],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      const mods = rule.conditions.filter((condition) => condition.ident === "HasExplicitMod");
      assert.deepEqual(mods.map((mod) => mod.value), [["of Fury"]]);
      assert.deepEqual(mods.map((mod) => mod.operator), [[">=", 1]]);
    });

    await t.test("combines a condition change and rename in one batch", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [
          {entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: ["Ring"]},
          {entryId: "?CustomRuleB", op: "rename", name: "Batch B"},
        ],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      assert.equal(rule.name, "Batch B");
      assert.deepEqual(rule.conditions.find((condition) => condition.ident === "BaseType")?.value, ["Ring"]);
    });

    await t.test("rejects remove and set on the same line", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: current.revision,
            ops: [
              {entryId: "?CustomRuleB", op: "removeCondition", ident: "BaseType", identIndex: 1},
              {entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", identIndex: 1, value: ["Ring"]},
            ],
          }),
        /CONDITION_BATCH_CONFLICT/,
      );
    });

    await t.test("restores when postcondition evaluation throws", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.throwCustomPostcondition = true");
      try {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: before.revision,
              ops: [{entryId: "?CustomRuleB", op: "rename", name: "Throw B"}],
            }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.throwCustomPostcondition = false");
      }
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getCustomRule("?CustomRuleB")).name, "Batch B");
    });

    await t.test("restores when the postcondition sees a target style change", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.failCustomStylePostcondition = true");
      try {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: before.revision,
              ops: [{entryId: "?CustomRuleB", op: "rename", name: "Styled B"}],
            }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.failCustomStylePostcondition = false");
      }
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getCustomRule("?CustomRuleB")).name, "Batch B");
      assert.notEqual((await session.getCustomRule("?CustomRuleB")).style.textColor, "rgb(9, 9, 9)");
    });

    await t.test("rejects an inactive custom rule", async () => {
      const current = await session.status();
      await cdp!.evaluate("window.__testState.inactiveCustomRule = true");
      try {
        await assert.rejects(
          () =>
            session.editCustomRule({
              expectedRevision: current.revision,
              ops: [{entryId: "?CustomRuleB", op: "setPriority", priority: 5800}],
            }),
          /CUSTOM_RULE_INACTIVE/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.inactiveCustomRule = false");
      }
    });

    await t.test("appends a numeric condition with the default operator", async () => {
      const before = await session.status();
      await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "AreaLevel", value: 75}],
      });
      const rule = await session.getCustomRule("?CustomRuleB");
      const area = rule.conditions.find((condition) => condition.ident === "AreaLevel");
      assert.equal(area?.operator, ">=");
      assert.equal(area?.value, 75);
      const values = await cdp!.evaluate<any[]>("window.__testState.changeValues");
      const change = values.filter((value) => value.entryId === "?CustomRuleB" && value.identifier.identifier === "AreaLevel").at(-1);
      assert.deepEqual(change.identifier, {identifier: "AreaLevel", mode: "normal", index: 1, version: 3, isReal: true});
      assert.deepEqual(change.newValue, {isWildcard: false, numericValue: 75, operator: ">=", version: 2});
    });

    await t.test("records list change shapes for persistence", async () => {
      const values = await cdp!.evaluate<any[]>("window.__testState.changeValues");
      const listSet = values.filter((value) => value.entryId === "?CustomRuleB" && value.identifier.identifier === "BaseType" && value.identifier.mode === "change").at(-1);
      assert.ok(listSet);
      assert.equal(listSet.identifier.index, 1);
      assert.equal(listSet.newValue.logic, "change");
      assert.equal(listSet.newValue.isWildcard, false);
      assert.ok(Array.isArray(listSet.newValue.added));
      assert.ok(Array.isArray(listSet.newValue.removed));
      assert.equal(listSet.newValue.operator, "==");
      const listRemove = values.filter((value) => value.entryId === "?CustomRuleB" && value.identifier.identifier === "HasExplicitMod" && value.newValue && value.newValue.isWildcard === true).at(-1);
      assert.ok(listRemove);
      assert.equal(listRemove.identifier.mode, "change");
      assert.equal(listRemove.newValue.version, 2);
    });

    await t.test("rejects an unknown condition ident", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: current.revision,
            ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "NotARealIdent", value: "x"}],
          }),
        /CONDITION_IDENT_UNKNOWN/,
      );
    });

    await t.test("rejects a numeric condition given a string value", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editCustomRule({
            expectedRevision: current.revision,
            ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "AreaLevel", value: "75"}],
          }),
        /CONDITION_VALUE_INVALID/,
      );
    });
    await t.test("dry runs adding a rule from a template with a deterministic id", async () => {
      const before = await session.status();
      const input = {
        expectedRevision: before.revision,
        dryRun: true,
        ops: [{op: "add" as const, templateBuilderName: "?CCustomRule", name: "New A", targetWaypoint: "c4.gear", priority: 4200}],
      };
      const first = await session.editCustomRule(input);
      const second = await session.editCustomRule(input);
      assert.equal(first.dryRun, true);
      assert.match(first.createdEntryId ?? "", /^\?CCustomRuleD[a-z0-9]+$/);
      assert.equal(second.createdEntryId, first.createdEntryId);
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.listCustomRules()).rules.some((rule) => rule.entryId === first.createdEntryId), false);
    });

    await t.test("adds a rule from a template and applies metadata", async () => {
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{op: "add", templateBuilderName: "?CCustomRule", name: "New A", targetWaypoint: "c4.gear", priority: 4200}],
      });
      assert.notEqual(result.revision, before.revision);
      assert.match(result.createdEntryId ?? "", /^\?CCustomRuleD/);
      const rule = await session.getCustomRule(result.createdEntryId!);
      assert.equal(rule.name, "New A");
      assert.equal(rule.targetWaypoint, "c4.gear");
      assert.equal(rule.priority, 4200);
      assert.equal(rule.frozen, false);
      assert.ok(rule.conditions.length > 0);
    });

    await t.test("adds from a frozen template entry", async () => {
      const current = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: current.revision,
        ops: [{op: "add", templateEntryId: "?NameCollision", name: "From Frozen"}],
      });
      const rule = await session.getCustomRule(result.createdEntryId!);
      assert.equal(rule.name, "From Frozen");
      assert.ok(rule.conditions.length > 0);
    });

    await t.test("rejects missing templates and duplicate ids", async () => {
      const current = await session.status();
      await assert.rejects(
        () => session.editCustomRule({expectedRevision: current.revision, ops: [{op: "add", name: "No template"}]}),
        /TEMPLATE_REQUIRED/,
      );
      await assert.rejects(
        () => session.editCustomRule({expectedRevision: current.revision, ops: [{op: "add", templateBuilderName: "?Missing"}]}),
        /TEMPLATE_NOT_FOUND/,
      );
      await assert.rejects(
        () => session.editCustomRule({
          expectedRevision: current.revision,
          ops: [{op: "add", templateBuilderName: "?CCustomRule", newEntryId: "?Dwrong"}],
        }),
        /CUSTOM_RULE_ID_INVALID/,
      );
      const created = await session.editCustomRule({
        expectedRevision: current.revision,
        ops: [{op: "add", templateBuilderName: "?CCustomRule", newEntryId: "?CCustomRuleDduplicate"}],
      });
      await assert.rejects(
        () => session.editCustomRule({
          expectedRevision: created.revision,
          ops: [{op: "add", templateBuilderName: "?CCustomRule", newEntryId: "?CCustomRuleDduplicate"}],
        }),
        /CUSTOM_RULE_EXISTS/,
      );
    });
    await t.test("clones conditions, style, target, and priority", async () => {
      const source = await session.getCustomRule("?CustomRuleA");
      const before = await session.status();
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleA", op: "clone", name: "Clone A"}],
      });
      assert.notEqual(result.revision, before.revision);
      assert.match(result.createdEntryId ?? "", /^\?CCustomRuleD/);
      const clone = await session.getCustomRule(result.createdEntryId!);
      assert.equal(clone.name, "Clone A");
      assert.equal(clone.targetWaypoint, source.targetWaypoint);
      assert.equal(clone.priority, source.priority);
      assert.deepEqual(
        clone.conditions.map((condition) => ({ident: condition.ident, identIndex: condition.identIndex, operator: condition.operator, value: condition.value})),
        source.conditions.map((condition) => ({ident: condition.ident, identIndex: condition.identIndex, operator: condition.operator, value: condition.value})),
      );
      assert.deepEqual(clone.style, source.style);
      assert.equal((await session.getCustomRule("?CustomRuleA")).name, source.name);
    });

    await t.test("requires a new name and a deterministic clone id", async () => {
      const current = await session.status();
      await assert.rejects(
        () => session.editCustomRule({expectedRevision: current.revision, ops: [{entryId: "?CustomRuleA", op: "clone"}]} as never),
        /NAME_REQUIRED/,
      );
      const input = {expectedRevision: current.revision, dryRun: true as const, ops: [{entryId: "?CustomRuleA" as const, op: "clone" as const, name: "Clone B"}]};
      const first = await session.editCustomRule(input);
      const second = await session.editCustomRule(input);
      assert.equal(first.createdEntryId, second.createdEntryId);
    });

    await t.test("rejects cloning frozen, tier, and section entries", async () => {
      const current = await session.status();
      for (const entryId of ["?NameCollision", "?TierRuleANewTier", "c4.gear"]) {
        await assert.rejects(
          () => session.editCustomRule({expectedRevision: current.revision, ops: [{entryId, op: "clone", name: "Nope"}]}),
          /CUSTOM_RULE_NOT_EDITABLE/,
        );
      }
    });
    await t.test("dry runs removing an existing custom rule", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleA");
      const dry = await session.editCustomRule({
        expectedRevision: before.revision,
        dryRun: true,
        ops: [{entryId: "?CustomRuleA", op: "remove"}],
      });
      assert.equal(dry.dryRun, true);
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getCustomRule("?CustomRuleA")).name, beforeRule.name);
    });

    await t.test("removes a custom rule and all its conditional changes", async () => {
      const before = await session.status();
      const beforeRule = await session.getCustomRule("?CustomRuleA");
      const result = await session.editCustomRule({
        expectedRevision: before.revision,
        ops: [{entryId: "?CustomRuleA", op: "remove"}],
      });
      assert.equal(result.changes[0]?.property, "remove");
      assert.equal((result.changes[0]?.from as {name?: string} | null)?.name, beforeRule.name);
      await assert.rejects(() => session.getCustomRule("?CustomRuleA"), /CUSTOM_RULE_NOT_FOUND/);
      const state = await session.getState() as {saveStateContent: string};
      const content = JSON.parse(state.saveStateContent);
      const changes = (content.changeGroups || []).flatMap((group: any) => group.groupChanges || []);
      assert.equal(changes.some((change: any) => change.changeValue && String(change.changeValue.entryId) === "?CustomRuleA"), false);
    });

    await t.test("rejects removing frozen, tier, and section entries", async () => {
      const current = await session.status();
      for (const entryId of ["?NameCollision", "?TierRuleANewTier", "c4.gear"]) {
        await assert.rejects(
          () => session.editCustomRule({expectedRevision: current.revision, ops: [{entryId, op: "remove"}]}),
          /CUSTOM_RULE_NOT_EDITABLE/,
        );
      }
    });
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid, profile);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
    await rm(projectRoot, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
  }
});
