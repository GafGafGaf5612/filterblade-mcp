import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {launchChrome} from "../../src/browser/launcher.js";
import {CdpConnection, selectPageTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {BRIDGE_GLOBAL, BRIDGE_VERSION} from "../../src/filterblade/bridgeSource.js";
import {loadVerifiedFingerprints} from "../../src/filterblade/fingerprint.js";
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

test("bridge contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-bridge-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-bridge-project-"));
  let pid: number | null = null;
  let cdp: CdpConnection | null = null;

  try {
    const launched = await launchChrome({profileDir: profile, url: app.url});
    pid = launched.pid;
    const target = await selectPageTarget(`http://127.0.0.1:${launched.port}`, app.url);
    cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
    await waitForAppPage(cdp, app.url);
    const bridge = new Bridge(cdp, new URL(app.url).origin);

    await t.test("injects the bridge idempotently", async () => {
      await bridge.inject();
      await bridge.inject();
      assert.equal(await cdp!.evaluate(`window["${BRIDGE_GLOBAL}"].version`), BRIDGE_VERSION);
    });

    await t.test("lintFilter returns structured issues", async () => {
      const lint = await bridge.call<any>("lintFilter", [{}]);
      assert.match(lint.revision, /^sha256:/);
      assert.ok(lint.ruleCount > 0);
      assert.ok(Array.isArray(lint.issues));
      assert.equal(typeof lint.summary.error, "number");
      assert.equal(typeof lint.summary.warning, "number");
      assert.equal(typeof lint.summary.info, "number");
    });

    await t.test("lintFilter reports duplicate actions and duplicate BaseType values", async () => {
      await cdp.evaluate(`(() => {
        const entry = {
          entryId: "?SyntheticLint",
          active: true,
          frozen: false,
          getFrozen: () => false,
          getDisplayName: () => "Synthetic Lint Rule",
          isActive_ForUser: () => true,
          getAppearanceIdents: () => ["SetTextColor"],
          getIdentList: () => ["BaseType", "SetTextColor", "SetTextColor"],
          get_Opera: () => "==",
          getDynamicValue: (ident) => ident === "BaseType" ? ["Ring", "Ring"] : (ident === "ShowHide" ? "Show" : null),
          compileFullText: () => "Show # synthetic\\n\\tBaseType == \\"Ring\\" \\"Ring\\"\\n\\tSetTextColor 1 2 3\\n\\tSetTextColor 1 2 3"
        };
        window.__fbLintSynthetic = entry;
        gFilterBlade.filterData.filterEntries.push(entry);
        return true;
      })()`);
      try {
        const lint = await bridge.call<any>("lintFilter", [{}]);
        assert.ok(lint.issues.some((issue: any) =>
          String(issue.entryId) === "?SyntheticLint" && issue.code === "DUPLICATE_BASE_TYPE",
        ));
        assert.ok(lint.issues.some((issue: any) =>
          String(issue.entryId) === "?SyntheticLint" && issue.code === "DUPLICATE_ACTION",
        ));
      } finally {
        await cdp.evaluate(`(() => {
          const entry = window.__fbLintSynthetic;
          const list = gFilterBlade.filterData.filterEntries;
          const index = list.indexOf(entry);
          if (index >= 0) list.splice(index, 1);
          delete window.__fbLintSynthetic;
          return true;
        })()`);
      }
    });

    await t.test("self-check passes on the fake app", async () => {
      const result = await bridge.selfCheck();
      assert.equal(result.ok, true);
      assert.deepEqual(result.missing, []);
      assert.equal(result.appVersion, "test-1");
      assert.equal(result.filterVersion, "test-filter");
      assert.equal(result.optionFileVersion, "test-options");
    });

    await t.test("self-check reports missing symbols", async () => {
      await cdp!.evaluate("window.__savedVE = VisualEditor; window.VisualEditor = undefined");
      const result = await bridge.selfCheck();
      assert.equal(result.ok, false);
      assert.ok(result.missing.includes("VisualEditor"));
      await cdp!.evaluate("window.VisualEditor = window.__savedVE");
    });

    await t.test("fingerprint ignores the loaded filter version", async () => {
      const before = await bridge.fingerprint();
      await cdp!.evaluate("window.__savedFilterVersion = getCurrentFilterVersion; getCurrentFilterVersion = () => 'another-filter-version'");
      try {
        const after = await bridge.fingerprint();
        assert.equal(after.filterVersion, "another-filter-version");
        assert.equal(after.value, before.value);
      } finally {
        await cdp!.evaluate("getCurrentFilterVersion = window.__savedFilterVersion");
      }
    });

    await t.test("unknown fingerprint is not verified", async () => {
      const prints = await loadVerifiedFingerprints(projectRoot);
      const fingerprint = await bridge.fingerprint();
      assert.equal(prints.includes(fingerprint.value), false);
      assert.match(fingerprint.value, /^sha256:[0-9a-f]{64}$/);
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
