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
      assert.equal(status.sectionCount, 2);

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
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
