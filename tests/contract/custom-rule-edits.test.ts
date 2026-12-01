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
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
