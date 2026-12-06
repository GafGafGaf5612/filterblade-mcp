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

test("my filters contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-myfilters-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-myfilters-project-"));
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
    let createdName = "";

    await t.test("lists saved filters", async () => {
      const list = await session.myFiltersList();
      assert.equal(list[0]?.saveStateName, "saved-1");
      assert.equal(list[0]?.displayName, "Saved Filter");
    });

    await t.test("unwraps the real cloud value envelope", async () => {
      await cdp!.evaluate("window.__testState.wrapCloudList = true");
      try {
        const list = await session.myFiltersList();
        assert.equal(list.length, 1);
        assert.equal(list[0]?.saveStateName, "saved-1");
      } finally {
        await cdp!.evaluate("window.__testState.wrapCloudList = false");
      }
    });

    await t.test("creates and updates a filter", async () => {
      const current = await session.status();
      const created = await session.myFiltersSave({
        mode: "create",
        name: "Test",
        description: "created by the contract test",
        isPublic: true,
        tags: [7],
        expectedRevision: current.revision,
      }, "create-key");
      createdName = created.saveStateName;
      assert.equal(created.iterationCount, 0);
      const replay = await session.myFiltersSave({
        mode: "create",
        name: "Test",
        description: "created by the contract test",
        isPublic: true,
        tags: [7],
        expectedRevision: current.revision,
      }, "create-key");
      assert.equal(replay.saveStateName, created.saveStateName);
      assert.equal(
        (await session.myFiltersList()).filter((filter) => filter.displayName === "Test").length,
        1,
      );
      const updated = await session.myFiltersSave({
        mode: "update",
        name: "Test",
        saveStateName: created.saveStateName,
        expectedRevision: current.revision,
        expectedIterationCount: 0,
      });
      assert.equal(updated.iterationCount, 1);
      const saved = (await session.myFiltersList()).find((filter) => filter.saveStateName === created.saveStateName);
      assert.equal(saved?.isPublic, true);
      assert.deepEqual(saved?.tags, [7]);
      assert.equal(
        await cdp!.evaluate<number>("window.__testState.receivedProfileSaveStates"),
        0,
        "saving must not push the fetched entry into the editor",
      );
    });

    await t.test("loads a cloud filter", async () => {
      const current = await session.status();
      const loaded = await session.myFiltersLoad(createdName, current.revision, 1);
      assert.match(loaded.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(loaded.iterationCount, 1);
      assert.equal(await cdp!.evaluate<number>("window.__testState.receivedProfileSaveStates"), 0);
    });

    await t.test("rejects a cloud conflict", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.myFiltersSave({
            mode: "update",
            name: "Saved Filter",
            saveStateName: "saved-1",
            expectedIterationCount: 99,
            expectedRevision: current.revision,
          }),
        /CLOUD_CONFLICT/,
      );
    });

    await t.test("delete requires the exact confirm token", async () => {
      const current = await session.status();
      await assert.rejects(
        () => session.myFiltersDelete("saved-1", current.revision, 0, "yes" as "DELETE"),
        /CONFIRM_REQUIRED/,
      );
      const result = await session.myFiltersDelete("saved-1", current.revision, 0, "DELETE", "delete-key");
      assert.equal(result.deleted, true);
      assert.ok(result.backupPath.includes("cloud-saved-1"));
      const replay = await session.myFiltersDelete("saved-1", current.revision, 0, "DELETE", "delete-key");
      assert.deepEqual(replay, result);
      const list = await session.myFiltersList();
      assert.equal(list.some((filter) => filter.saveStateName === "saved-1"), false);
      assert.equal(await cdp!.evaluate<number>("window.__testState.receivedProfileSaveStates"), 0);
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
