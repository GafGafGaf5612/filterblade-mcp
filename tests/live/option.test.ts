import test from "node:test";
import assert from "node:assert/strict";
import {mkdir, rm} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live option file export and import", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const backupPath = path.join(projectRoot, "state", "live-option-backup.filterBladeSaveFile");
  const optionPath = path.join(projectRoot, "state", "live-option.options");
  await mkdir(path.dirname(optionPath), {recursive: true});
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    const before = await session.status();
    const saved = await session.saveState("state/live-option-backup.filterBladeSaveFile");
    assert.equal(saved.revision, before.revision);
    try {
      const exported = await session.exportOptionFile({path: "state/live-option.options"});
      assert.ok(exported.bytes > 0);
      assert.ok(exported.lineCount > 0);
      const imported = await session.importOptionFile({
        path: "state/live-option.options",
        expectedRevision: before.revision,
        confirm: "IMPORT",
      });
      assert.ok(imported.lineCount > 0);
    } finally {
      const current = await session.status();
      if (current.revision !== saved.revision) {
        await session.loadState(backupPath, current.revision, {allowBaseMismatch: true});
      }
    }
  } finally {
    await cdp.close();
    await rm(optionPath, {force: true});
    await rm(backupPath, {force: true});
  }
});
