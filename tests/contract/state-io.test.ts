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
import {readSaveStateFile, writeSaveStateFile} from "../../src/filterblade/stateIO.js";
import {revisionOf} from "../../src/core/revision.js";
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

function fixtureWithBase(version: string): unknown {
  return {
    display_name: "Fixture",
    is_preset: false,
    date_modified: 1,
    saveStateContent: JSON.stringify({
      version: 1,
      filterName: "test-filter",
      strictness: {name: "Semi-Strict"},
      style: "Normal",
      metaData: {filterVersion: version},
      changeGroups: [],
    }),
    meta_json_string: {changeCount: 0},
    tags: [],
  };
}

test("state IO contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-state-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-state-project-"));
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

    let savedFile = "";

    await t.test("saves and reloads a state", async () => {
      const file = path.join(projectRoot, "saved.filterBladeSaveFile");
      savedFile = file;
      const saved = await session.saveState(file);
      assert.equal(saved.roundTrip, "ok");
      const current = await session.status();
      const loaded = await session.loadState(file, current.revision);
      assert.equal(loaded.revision, saved.revision);
    });

    await t.test("loads by idempotency key", async () => {
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(4, 5, 6)"}}],
      });
      const changed = await session.status();
      const first = await session.loadState(savedFile, changed.revision, {idempotencyKey: "load-key"});
      const second = await session.loadState(savedFile, changed.revision, {idempotencyKey: "load-key"});
      assert.equal(second.revision, first.revision);
      const records = (await session.listOperations(50)).filter((record) => record.idempotencyKey === "load-key");
      assert.equal(records.length, 1);
      assert.equal(records[0]?.phase, "committed");
    });

    await t.test("snapshots an existing target before overwriting it", async () => {
      const existing = await readSaveStateFile(savedFile);
      const existingRevision = revisionOf(existing.outer);
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(7, 8, 9)"}}],
      });
      await session.saveState(savedFile);
      const snapshots = await store.listSnapshots(50);
      assert.ok(
        snapshots.some((snapshot) => snapshot.label === "pre-overwrite" && snapshot.revision === existingRevision),
      );
    });

    await t.test("rejects a path outside the project", async () => {
      await assert.rejects(() => session.saveState("../outside.filterBladeSaveFile"), /PATH_OUTSIDE_PROJECT/);
    });

    await t.test("base mismatch requires opt-in", async () => {
      const fixture = path.join(projectRoot, "old-base.filterBladeSaveFile");
      await writeSaveStateFile(fixture, fixtureWithBase("old"));
      const current = await session.status();
      await assert.rejects(
        () => session.loadState(fixture, current.revision),
        /STATE_BASE_MISMATCH/,
      );
      const loaded = await session.loadState(fixture, current.revision, {allowBaseMismatch: true});
      assert.ok(loaded.warnings.some((warning) => warning.includes("base")));
      await session.loadState(savedFile, (await session.status()).revision);
    });

    await t.test("warns when a load drops changes", async () => {
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [
          {id: "Uniques Tier 1", style: {textColor: "rgb(10, 20, 30)"}},
          {id: "Uniques Tier 1", style: {borderColor: "rgb(40, 50, 60)"}},
        ],
      });
      const file = path.join(projectRoot, "two-changes.filterBladeSaveFile");
      await session.saveState(file);
      const beforeLoad = await session.status();
      await cdp!.evaluate("window.__testState.dropOnLoad = true");
      const loaded = await session.loadState(file, beforeLoad.revision);
      await cdp!.evaluate("window.__testState.dropOnLoad = false");
      assert.ok(loaded.warnings.some((warning) => warning.includes("dropped changes")));
    });

    await t.test("lists snapshots and reverts to one", async () => {
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
      });
      const snapshots = await session.listSnapshots(20);
      assert.ok(snapshots.some((snapshot) => snapshot.label === "pre-edit"));
      const targetSnapshot = snapshots.find((snapshot) => snapshot.revision === before.revision);
      assert.ok(targetSnapshot);
      const reverted = await session.revert(targetSnapshot.id, (await session.status()).revision);
      assert.equal(reverted.revision, before.revision);
    });

    await t.test("reverts by idempotency key", async () => {
      const snapshots = await session.listSnapshots(20);
      const target = snapshots.find((snapshot) => snapshot.label === "pre-edit");
      assert.ok(target);
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(9, 8, 7)"}}],
      });
      const changed = await session.status();
      const first = await session.revert(target.id, changed.revision, "revert-key");
      const second = await session.revert(target.id, changed.revision, "revert-key");
      assert.equal(second.revision, first.revision);
      const records = (await session.listOperations(50)).filter(
        (record) => record.idempotencyKey === "revert-key",
      );
      assert.equal(records.length, 1);
      assert.equal(records[0]?.phase, "committed");
    });

    await t.test("diff reports the changed property", async () => {
      const before = await session.status();
      await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(7, 8, 9)"}}],
      });
      const diff = await session.diff();
      assert.ok(diff.changes.some((change) => change.ruleId === "Uniques Tier 1" && change.property === "textColor"));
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
