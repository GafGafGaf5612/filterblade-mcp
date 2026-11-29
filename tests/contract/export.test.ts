import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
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

test("export contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-export-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-export-project-"));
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

    await t.test("writes one file per strictness with real names", async () => {
      const before = await session.status();
      const outDir = path.join(projectRoot, "out");
      const result = await session.exportAll({outDir, name: "My Filter"});
      assert.equal(result.files.length, 7);
      assert.equal(result.baseName, "My Filter");
      for (const file of result.files) {
        assert.ok(file.path.includes(`My Filter_${file.index}_`));
        const text = await readFile(file.path, "utf8");
        assert.ok(text.includes(`FILTER ${file.strictness}`));
        assert.match(file.sha256, /^[0-9a-f]{64}$/);
      }
      const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as {
        appVersion: string;
        files: unknown[];
      };
      assert.equal(manifest.appVersion, "test-1");
      assert.equal(manifest.files.length, 7);
      const after = await session.status();
      assert.equal(after.strictness, before.strictness);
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
