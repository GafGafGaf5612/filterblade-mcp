import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {launchChrome} from "../../src/browser/launcher.js";
import {CdpConnection, selectPageTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FingerprintGate} from "../../src/filterblade/fingerprint.js";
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

test("catalog and status contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-catalog-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-catalog-project-"));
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
    const gate = new FingerprintGate(projectRoot, bridge);
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot), {
      fingerprintGate: gate,
      port: launched.port,
      profile,
    });

    await t.test("status reports the loaded filter", async () => {
      const status = await session.status();
      assert.equal(status.loggedIn, true);
      assert.equal(status.userName, "tester");
      assert.equal(status.filterName, "test-filter");
      assert.equal(status.strictness, "Semi-Strict");
      assert.match(status.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(status.verified, false);
    });

    await t.test("lists rules with activity and style", async () => {
      const page = await session.listRules({});
      assert.equal(page.rules.length, 3);
      const tier3 = page.rules.find((rule) => rule.id === "Uniques Tier 3");
      assert.equal(tier3?.activeAtCurrentStrictness, false);
      const tier1 = page.rules.find((rule) => rule.id === "Uniques Tier 1");
      assert.equal(tier1?.style.textColor, "rgb(255, 0, 0)");
    });

    await t.test("filters by query", async () => {
      const page = await session.listRules({query: "tier 3"});
      assert.equal(page.rules.length, 1);
      assert.equal(page.rules[0]?.id, "Uniques Tier 3");
    });

    await t.test("getRule returns conditions and inactive reason", async () => {
      const rule = await session.getRule("Uniques Tier 3");
      assert.equal(rule.inactiveReason, "Disabled starting with Uber Plus Strict");
      assert.deepEqual(rule.conditions[0], {ident: "Rarity", operator: "==", value: ["Unique"]});
    });

    await t.test("openRule calls jumpToEntry", async () => {
      await session.openRule("Uniques Tier 1");
      const jumps = await cdp!.evaluate<string[]>("window.__testState.jumps");
      assert.deepEqual(jumps, ["Uniques Tier 1"]);
    });

    await t.test("an unverified fingerprint blocks mutations", async () => {
      const current = await session.status();
      await assert.rejects(() => session.setStrictness("Uber Plus Strict", current.revision), /APP_CHANGED_UNVERIFIED/);
      await assert.rejects(
        () => session.loadState("tests/fixtures/start.filterBladeSaveFile", current.revision),
        /APP_CHANGED_UNVERIFIED/,
      );
      await gate.record();
    });

    await t.test("setStrictness switches the working level and warns", async () => {
      const startRevision = (await session.status()).revision;
      const result = await session.setStrictness("Uber Plus Strict", startRevision);
      assert.equal(result.strictness, "Uber Plus Strict");
      assert.ok(result.warning.includes("persist"));
      assert.equal(await cdp!.evaluate<string>("window.__testState.strictness"), "Uber Plus Strict");
      const replayRevision = (await session.status()).revision;
      const replay = await session.setStrictness("Soft", replayRevision, "strict-key");
      assert.equal(replay.strictness, "Soft");
      await session.setStrictness("Uber Plus Strict", (await session.status()).revision);
      const cached = await session.setStrictness("Soft", replayRevision, "strict-key");
      assert.equal(cached.strictness, "Soft");
      assert.equal(await cdp!.evaluate<string>("window.__testState.strictness"), "Uber Plus Strict");
      const records = (await session.listOperations(50)).filter(
        (record) => record.idempotencyKey === "strict-key",
      );
      assert.equal(records.length, 1);
      assert.equal(records[0]?.phase, "committed");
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
