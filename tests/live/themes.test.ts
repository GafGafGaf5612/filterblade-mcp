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

test("live custom theme create, edit, rename, and delete", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const backupPath = path.join(projectRoot, "state", "live-theme-backup.filterBladeSaveFile");
  await mkdir(path.dirname(backupPath), {recursive: true});
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const before = await session.status();
    const saved = await session.saveState("state/live-theme-backup.filterBladeSaveFile");
    assert.equal(saved.revision, before.revision);
    const suffix = Date.now().toString(36);
    const firstName = `Agent Theme ${suffix}`;
    const secondName = `Agent Theme ${suffix} Renamed`;
    const styleOfTheme = (theme: Record<string, unknown>) => theme.style as {
      textColor?: string;
      fontSize?: number;
    };
    try {
      const created = await session.createTheme({name: firstName, expectedRevision: before.revision});
      assert.match(String(created.theme.styleId), /^\.custom_/);
      const createdId = String(created.theme.styleId);

      const edited = await session.editTheme({
        styleId: createdId,
        style: {textColor: "#ff0000", fontSize: 42},
        expectedRevision: created.revision,
      });
      assert.equal(styleOfTheme(edited.theme).textColor, "rgb(255, 0, 0)");
      assert.equal(styleOfTheme(edited.theme).fontSize, 42);

      const exported = await session.exportTheme({
        styleId: createdId,
        path: "state/live-theme.json",
      });
      assert.ok(exported.bytes > 0);
      const imported = await session.importTheme({
        path: "state/live-theme.json",
        expectedRevision: edited.revision,
        name: `Agent Theme ${suffix} Imported`,
      });
      assert.match(imported.styleId, /^\.custom_/);
      const importedTheme = await session.getTheme(imported.styleId);
      assert.equal(styleOfTheme(importedTheme.theme).textColor, "rgb(255, 0, 0)");
      await session.deleteTheme({
        styleId: imported.styleId,
        confirm: "DELETE",
        expectedRevision: imported.revision,
      });

      const renamed = await session.renameTheme({
        styleId: createdId,
        name: secondName,
        expectedRevision: (await session.status()).revision,
      });
      const renamedId = String(renamed.theme.styleId);
      assert.notEqual(renamedId, createdId);
      assert.equal(styleOfTheme(renamed.theme).textColor, "rgb(255, 0, 0)");

      const listed = await session.listCustomThemes();
      assert.ok(listed.themes.some((theme) => theme.styleId === renamedId));
      assert.equal(listed.themes.some((theme) => theme.styleId === createdId), false);

      const deleted = await session.deleteTheme({
        styleId: renamedId,
        confirm: "DELETE",
        expectedRevision: renamed.revision,
      });
      assert.equal(deleted.styleId, renamedId);
      const after = await session.listCustomThemes();
      assert.equal(after.themes.some((theme) => theme.styleId === renamedId), false);
    } finally {
      const current = await session.status();
      if (current.revision !== saved.revision) {
        await session.loadState(backupPath, current.revision, {allowBaseMismatch: true});
      }
    }
  } finally {
    await cdp.close();
    await rm(backupPath, {force: true});
    await rm("state/live-theme.json", {force: true});
  }
});
