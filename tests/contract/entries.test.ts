import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {launchChrome} from "../../src/browser/launcher.js";
import {CdpConnection, selectPageTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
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

test("entry read model contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-entries-"));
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
    await cdp.evaluate("window.__seedTarget('?CustomRuleA', 'c4.gear')");

    await t.test("lists every entry kind with a stable id", async () => {
      const result = await bridge.call<{revision: string; entries: Array<Record<string, any>>}>("listEntries");
      assert.match(result.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(result.entries.length, 10);
      assert.deepEqual(
        new Set(result.entries.map((entry) => entry.kind)),
        new Set(["catalog", "custom", "tier", "section", "filler", "comment", "unknown"]),
      );
      const custom = result.entries.find((entry) => entry.entryId === "?CustomRuleA");
      assert.ok(custom);
      assert.equal(custom.name, "Shared Name");
      assert.equal(custom.conditional, true);
      assert.equal(custom.section, "c4.gear");
      assert.equal(custom.styleCombo, "style_1");
      assert.deepEqual(custom.sound, {ident: "PlayAlertSound", id: "6", volume: 154});
      assert.deepEqual(custom.effect, {color: "Red", temp: false});
      assert.deepEqual(custom.minimap, {size: 0, color: "Red", shape: "Star"});
      assert.ok((custom.capabilities as string[]).includes("sound"));
      const hidden = result.entries.find((entry) => entry.entryId === "?CustomRuleB");
      assert.ok(hidden);
      assert.equal(hidden.showHide, "Hide");
      assert.equal(hidden.disableDropSound, true);
      const section = result.entries.find((entry) => entry.entryId === "c0.start");
      assert.ok(section);
      assert.equal(section.kind, "section");
      assert.deepEqual(section.capabilities, ["read"]);
      const catalog = result.entries.find((entry) => entry.entryId === "355");
      assert.ok(catalog);
      assert.equal(catalog.kind, "catalog");
    });

    await t.test("returns structured details and raw text for a custom entry", async () => {
      const details = await bridge.call<any>("getEntry", ["?CustomRuleA"]);
      assert.match(details.revision, /^sha256:[0-9a-f]{64}$/);
      assert.equal(details.entryId, "?CustomRuleA");
      assert.ok(details.conditions.some((condition: any) => condition.ident === "Class"));
      assert.ok(details.conditions.some((condition: any) => condition.ident === "HasExplicitMod"));
      assert.ok(!details.conditions.some((condition: any) => condition.ident === "SetTextColor"));
      assert.match(details.raw, /# FilterBlade: Conditional Entry/);

      const missing = await bridge.call<any>("getEntry", ["?Nope"]);
      assert.equal(missing.error.code, "ENTRY_NOT_FOUND");
    });

  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
  }
});
