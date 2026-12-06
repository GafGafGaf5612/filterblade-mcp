import test from "node:test";
import assert from "node:assert/strict";
import {mkdir, rm, writeFile} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live raw .filter import replaces the base and restores afterwards", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const importPath = path.join(projectRoot, "state", "live-import.filter");
  const backupPath = path.join(projectRoot, "state", "live-import-backup.filterBladeSaveFile");
  await mkdir(path.dirname(importPath), {recursive: true});
  await writeFile(
    importPath,
    [
      "# VERSION: 0.0.1",
      "# TYPE:     0-SOFT",
      "",
      "Show",
      "    SetTextColor 255 0 0 255",
      '    BaseType "Agent Import Rule"',
      "",
    ].join("\n"),
    "utf8",
  );
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const before = await session.status();
    const saved = await session.saveState("state/live-import-backup.filterBladeSaveFile");
    assert.equal(saved.revision, before.revision);

    try {
      const imported = await session.importFilter({
        path: "state/live-import.filter",
        expectedRevision: before.revision,
        confirm: "IMPORT",
      });
      assert.equal(imported.filterName, "Custom");
      assert.equal(imported.strictness, "Soft");
      assert.ok(imported.entryCount > 0);
      assert.match(String(imported.warning), /Soft strictness/);

      const afterImport = await session.status();
      assert.equal(afterImport.filterName, "Custom");
      assert.notEqual(afterImport.revision, before.revision);
    } finally {
      const current = await session.status();
      if (current.revision !== saved.revision) {
        const restored = await session.loadState(backupPath, current.revision, {
          allowBaseMismatch: true,
        });
        assert.match(restored.revision, /^sha256:/);
      }
      assert.equal((await session.status()).filterName, before.filterName);
    }
  } finally {
    await cdp.close();
    await rm(importPath, {force: true});
    await rm(backupPath, {force: true});
  }
});
