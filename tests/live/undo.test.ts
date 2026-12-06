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

test("live undo and redo a theme mutation", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const backupPath = path.join(projectRoot, "state", "live-undo-backup.filterBladeSaveFile");
  await mkdir(path.dirname(backupPath), {recursive: true});
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    const before = await session.status();
    const saved = await session.saveState("state/live-undo-backup.filterBladeSaveFile");
    assert.equal(saved.revision, before.revision);
    const name = `Agent Undo ${Date.now().toString(36)}`;
    try {
      const created = await session.createTheme({name, expectedRevision: before.revision});
      const styleId = String(created.theme.styleId);
      assert.ok((await session.listCustomThemes()).themes.some((theme) => theme.styleId === styleId));
      const undone = await session.undo(created.revision);
      assert.equal((await session.listCustomThemes()).themes.some((theme) => theme.styleId === styleId), false);
      const redone = await session.redo(undone.revision);
      assert.ok((await session.listCustomThemes()).themes.some((theme) => theme.styleId === styleId));
      await session.deleteTheme({styleId, confirm: "DELETE", expectedRevision: redone.revision});
    } finally {
      const current = await session.status();
      if (current.revision !== saved.revision) {
        await session.loadState(backupPath, current.revision, {allowBaseMismatch: true});
      }
    }
  } finally {
    await cdp.close();
    await rm(backupPath, {force: true});
  }
});
