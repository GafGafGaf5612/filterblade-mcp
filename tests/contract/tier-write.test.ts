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

test("btm write contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-btm-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-btm-project-"));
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

    const baseType = "Pyrophyte Staff";

    await t.test("dry run reports the change and restores the revision", async () => {
      const before = await session.status();
      const result = await session.editBtm({
        expectedRevision: before.revision,
        btmName: "MasterBtmGear",
        dryRun: true,
        ops: [{op: "set", baseType, tier: 2}],
      });
      assert.equal(result.dryRun, true);
      assert.equal(result.revision, before.revision);
      assert.deepEqual(result.changes, [{
        baseType,
        from: {tier: 0, mode: 0},
        to: {tier: 2, mode: 0},
      }]);
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const btm = await session.getBtm("MasterBtmGear");
      assert.equal(btm.changeCount, 0);
    });

    await t.test("rejects a stale revision before writing", async () => {
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 2}],
        }),
        /STATE_CHANGED/,
      );
    });

    await t.test("rejects unknown base types, tiers, modes, and duplicate targets", async () => {
      const revision = (await session.status()).revision;
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Missing Base", tier: 1}],
        }),
        /BASE_TYPE_NOT_FOUND/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 5}],
        }),
        /TIER_OUT_OF_RANGE/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 1, mode: 1 as unknown as 0}],
        }),
        /BTM_MODE_INVALID/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [
            {op: "set", baseType, tier: 1},
            {op: "clear", baseType},
          ],
        }),
        /DUPLICATE_TARGET/,
      );
      assert.equal((await session.status()).revision, revision);
    });

    await t.test("sets a tier and lock mode, then clears it", async () => {
      const before = await session.status();
      const applied = await session.editBtm({
        expectedRevision: before.revision,
        btmName: "MasterBtmGear",
        ops: [{op: "set", baseType, tier: 2, mode: 2}],
      });
      assert.equal(applied.dryRun, false);
      assert.notEqual(applied.revision, before.revision);
      assert.deepEqual(applied.changes, [{
        baseType,
        from: {tier: 0, mode: 0},
        to: {tier: 2, mode: 2},
      }]);
      const changed = await session.getBtm("MasterBtmGear");
      const entry = changed.changes.find((candidate) => candidate.baseType === baseType);
      assert.deepEqual(entry, {baseType, tier: 2, mode: 2, locked: true});
      assert.equal(changed.lockedCount, 1);

      const cleared = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName: "MasterBtmGear",
        ops: [{op: "clear", baseType}],
      });
      assert.deepEqual(cleared.changes, [{
        baseType,
        from: {tier: 2, mode: 2},
        to: {tier: 0, mode: 0},
      }]);
      const restored = await session.getBtm("MasterBtmGear");
      assert.equal(restored.changes.some((candidate) => candidate.baseType === baseType), false);
      assert.equal(restored.lockedCount, 0);
    });

    await t.test("a no-op set is rejected without changing state", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: before.revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 0}],
        }),
        /NO_CHANGES/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("postcondition failure rolls back the whole batch", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.badBtmPostcondition = true");
      try {
        await assert.rejects(
          () => session.editBtm({
            expectedRevision: before.revision,
            btmName: "MasterBtmGear",
            ops: [{op: "set", baseType, tier: 3}],
          }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.badBtmPostcondition = false");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const btm = await session.getBtm("MasterBtmGear");
      assert.equal(btm.changes.some((candidate) => candidate.baseType === baseType), false);
    });

    const operations = await session.listOperations(20);
    assert.equal(operations.some((operation) => operation.tool === "fb_edit_btm" && operation.phase === "unknown"), false);
    assert.equal(operations.some((operation) => operation.tool === "fb_edit_btm" && operation.phase === "committed"), true);
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
