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

test("editor contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-editor-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-editor-project-"));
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

    await t.test("changes a rule color and returns a friendly diff", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(255, 215, 0)"}}],
      });
      assert.equal(result.dryRun, false);
      assert.equal(result.changes[0]?.property, "textColor");
      assert.equal(result.changes[0]?.ruleId, "Uniques Tier 1");
      assert.equal(result.changes[0]?.from, "rgb(255, 0, 0)");
      assert.notEqual(result.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
      assert.equal(rule.hasDelta, true);
      const deltas = await session.listRules({hasDelta: true});
      assert.ok(deltas.rules.some((entry) => entry.id === "Uniques Tier 1"));
    });

    await t.test("rejects a stale revision and records a human snapshot", async () => {
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: "sha256:stale",
            edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
          }),
        /STATE_CHANGED/,
      );
      const snapshots = await store.listSnapshots();
      assert.ok(snapshots.some((snapshot) => snapshot.label.startsWith("human@")));
    });

    await t.test("rejects an inactive rule by default", async () => {
      const current = await session.status();
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: current.revision,
            edits: [{id: "Uniques Tier 3", visibility: "Hide"}],
          }),
        /RULE_INACTIVE/,
      );
    });

    await t.test("dryRun restores the original revision", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        dryRun: true,
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
      });
      assert.equal(result.dryRun, true);
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
    });

    await t.test("a missing rule aborts the batch before any change", async () => {
      const before = await session.status();
      await assert.rejects(
        () =>
          session.editRules({
            expectedRevision: before.revision,
            edits: [
              {id: "Uniques Tier 1", visibility: "Hide"},
              {id: "Missing Rule", visibility: "Hide"},
            ],
          }),
        /RULE_NOT_FOUND/,
      );
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.showHide, "Show");
    });

    await t.test("an edit exception rolls back the whole batch", async () => {
      const before = await session.status();
      await cdp!.evaluate('window.__testState.failOnRuleId = "Gold Pile: Medium"');
      try {
        await assert.rejects(
          () =>
            session.editRules({
              expectedRevision: before.revision,
              edits: [
                {id: "Uniques Tier 1", style: {borderColor: "rgb(9, 9, 9)"}},
                {id: "Gold Pile: Medium", style: {backgroundColor: "rgb(9, 9, 9)"}},
              ],
            }),
          /EDIT_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.failOnRuleId = null");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.borderColor, "rgb(255, 0, 0)");
    });

    await t.test("postcondition failure rolls back", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.badPostcondition = true");
      try {
        await assert.rejects(
          () =>
            session.editRules({
              expectedRevision: before.revision,
              edits: [{id: "Uniques Tier 1", style: {borderColor: "rgb(9, 9, 9)"}}],
            }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.badPostcondition = false");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.style.borderColor, "rgb(255, 0, 0)");
    });

    await t.test("show/hide is a visibility diff", async () => {
      const before = await session.status();
      const result = await session.editRules({
        expectedRevision: before.revision,
        edits: [{id: "Uniques Tier 1", visibility: "Hide"}],
      });
      assert.ok(result.changes.some((change) => change.property === "visibility" && change.to === "Hide"));
      const rule = await session.getRule("Uniques Tier 1");
      assert.equal(rule.showHide, "Hide");
    });

    await t.test("an idempotency key replays the first edit result", async () => {
      const before = await session.status();
      assert.equal(before.pendingOperation, null);
      assert.equal(before.recoveryRequired, false);
      const input = {
        expectedRevision: before.revision,
        idempotencyKey: "contract-key-1",
        edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(7, 8, 9)"}}],
      };
      const first = await session.editRules(input);
      assert.ok(first.operationId);
      const afterFirst = await session.status();
      const second = await session.editRules({
        ...input,
        expectedRevision: afterFirst.revision,
      });
      assert.equal(second.operationId, first.operationId);
      assert.equal(second.revision, first.revision);
      assert.equal((await session.status()).revision, afterFirst.revision);
    });

    await t.test("reusing a key with a different payload fails", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editRules({
          expectedRevision: before.revision,
          idempotencyKey: "contract-key-1",
          edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(9, 9, 9)"}}],
        }),
        /IDEMPOTENCY_KEY_REUSED/,
      );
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
