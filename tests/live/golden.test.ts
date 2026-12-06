import test from "node:test";
import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {GOLDEN_BASE_NAME, GOLDEN_FILE_NAMES, sha256Hex} from "../../src/filterblade/selftest.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;
const FIXTURE = path.join("tests", "fixtures", "start.filterBladeSaveFile");

test("live FilterBlade", {skip: !live}, async (t) => {
  const projectRoot = process.cwd();
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    await session.open();
    const initial = await session.status();
    await session.loadState(FIXTURE, initial.revision, {allowBaseMismatch: true});

    await t.test("golden export matches the reference seven files", async () => {
      await mkdir(path.join(projectRoot, ".data"), {recursive: true});
      const out = await mkdtemp(path.join(projectRoot, ".data", "live-golden-"));
      try {
        const current = await session.status();
        const loaded = await session.loadState(FIXTURE, current.revision, {allowBaseMismatch: true});
        assert.equal(loaded.warnings.some((warning) => warning.includes("fixpoint")), false, loaded.warnings.join("; "));
        const result = await session.exportAll({outDir: out, name: GOLDEN_BASE_NAME});
        assert.equal(result.files.length, 7);
        for (const file of result.files) {
          const expectedName = GOLDEN_FILE_NAMES[file.index];
          assert.ok(expectedName, `no expected file for index ${file.index}`);
          const expected = path.join(projectRoot, "tests", "fixtures", "expected", expectedName);
          assert.equal(sha256Hex(await readFile(file.path)), sha256Hex(await readFile(expected)));
        }
      } finally {
        await rm(out, {recursive: true, force: true});
      }
    });

    await t.test("color edit survives save, load, and export", async () => {
      try {
        const before = await session.status();
        await session.editRules({
          expectedRevision: before.revision,
          edits: [{id: "Uniques Tier 1", style: {styleCombo: null, textColor: "rgb(255, 215, 0)"}}],
        });
        const saved = await session.saveState();
        await session.loadState(saved.path, (await session.status()).revision);
        const rule = await session.getRule("Uniques Tier 1");
        assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
      } finally {
        const current = await session.status();
        await session.loadState(FIXTURE, current.revision, {allowBaseMismatch: true});
      }
    });

    await t.test("dryRun returns the actual restored revision", async () => {
      const before = await session.status();
      const dry = await session.editRules({
        expectedRevision: before.revision,
        dryRun: true,
        edits: [{id: "Uniques Tier 1", style: {styleCombo: null, textColor: "rgb(1, 2, 3)"}, visibility: "Hide"}],
      });
      const after = await session.status();
      assert.equal(dry.revision, after.revision);
      assert.ok(dry.changes.some((change) => change.property === "textColor"));
      const rule = await session.getRule("Uniques Tier 1");
      assert.notEqual(rule.style.textColor, "rgb(1, 2, 3)");
      assert.notEqual(rule.showHide, "Hide");
    });

    await t.test("self-test verifies the golden fixture and records the fingerprint", async () => {
      const result = await session.selfTest();
      assert.equal(result.ok, true, result.reason);
      assert.equal(result.goldenCompared, true);
      assert.equal(result.exportedHashes.length, 7);
      assert.deepEqual(result.exportedHashes, result.expectedHashes);
      assert.equal(result.restored, true, result.warnings?.join("; "));
      assert.match(result.fingerprint, /^sha256:[0-9a-f]{64}$/);
      const verified = JSON.parse(
        await readFile(path.join(projectRoot, "state", "verified-fingerprints.json"), "utf8"),
      ) as string[];
      assert.ok(verified.includes(result.fingerprint));
    });
  } finally {
    cdp.close();
  }
});
