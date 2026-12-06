import test from "node:test";
import assert from "node:assert/strict";
import {mkdir, rm} from "node:fs/promises";
import path from "node:path";
import {connectLive, ensureCustomizer, ensureCustomRule, removeCustomRule} from "./support.js";

const live = process.env.FILTERBLADE_LIVE === "1";

test("sixth-pass workflow tools", {skip: !live}, async (t) => {
  const {cdp, session} = await connectLive();
  const backupPath = path.join(process.cwd(), "state", "live-workflow6-backup.filterBladeSaveFile");
  const exportDir = path.join("filters", "tmp-workflow6");
  const validatePath = path.join("state", "tmp-workflow6.filterBladeSaveFile");
  await mkdir(path.dirname(backupPath), {recursive: true});
  let presetId: string | null = null;
  let customEntryId: string | null = null;
  let savedRevision: string | null = null;
  try {
    const before = await session.status();
    savedRevision = (await session.saveState(backupPath)).revision;
    assert.ok(await ensureCustomizer(cdp));

    await t.test("bulk lifecycle dry-runs on one custom rule", async () => {
      assert.ok(await ensureCustomizer(cdp));
      const ensured = await ensureCustomRule(session, cdp);
      assert.ok(ensured != null);
      customEntryId = String(ensured.rule.entryId);
      const target = {entryIds: [customEntryId], limit: 10};
      const revision = (await session.status()).revision;

      const renamed = await session.bulkRenameCustomRules({
        expectedRevision: revision,
        target,
        prefix: "WF6 ",
        dryRun: true,
      });
      assert.equal(renamed.matched, 1);
      assert.equal(renamed.dryRun, true);

      const cloned = await session.bulkCloneCustomRules({
        expectedRevision: revision,
        target,
        count: 2,
        nameSuffix: " copy",
        dryRun: true,
      });
      assert.equal(cloned.matched, 1);
      assert.equal(cloned.clones, 2);

      const removed = await session.bulkRemoveCustomRules({
        expectedRevision: revision,
        target,
        dryRun: true,
      });
      assert.equal(removed.matched, 1);
    });

    await t.test("lists rule templates and catalogs", async () => {
      const templates = await session.listRuleTemplates({limit: 5});
      assert.ok(templates.total > 0);
      assert.ok(templates.templates.length <= 5);
      assert.ok(templates.templates.every((template) => template.key.length > 0));

      const icons = await session.listSaveStateIcons();
      assert.ok(icons.count > 0);
      assert.ok(icons.icons.includes("ChaosOrb.png"));

      const tags = await session.listPresetTags();
      assert.ok(tags.tags.some((tag) => tag.name === "Official"));

      const games = await session.listGames();
      assert.deepEqual(games.games.map((game) => game.id), ["Poe1", "Poe2"]);
      assert.ok(games.current === "Poe1" || games.current === "Poe2");
    });

    await t.test("summarizes and compares strictness", async () => {
      const summary = await session.strictnessSummary();
      assert.equal(summary.levels.length, 7);
      assert.ok(summary.levels.every((level) => level.bytes > 0 && level.lines > 0));
      const compared = await session.compareStrictness("Soft", "Uber Plus Strict");
      assert.equal(compared.left, "Soft");
      assert.equal(compared.right, "Uber Plus Strict");
      assert.ok(compared.onlyInLeft.length > 0);
      assert.ok(compared.onlyInRight.length >= 0);
    });

    await t.test("reports coverage and contrast", async () => {
      const uncovered = await session.findUncoveredBaseTypes({limit: 5});
      assert.ok(uncovered.dictionarySize > 0);
      assert.ok(uncovered.total >= 0);
      assert.ok(uncovered.baseTypes.length <= 5);

      const coverage = await session.coverageReport(["Chaos Orb", "Divine Orb"]);
      assert.equal(coverage.requested, 2);
      assert.ok(Array.isArray(coverage.report));

      const search = await session.searchRules({query: "Uniques", limit: 1});
      assert.ok(search.rules.length === 1);
      const contrast = await session.suggestContrast(String(search.rules[0]!.entryId));
      assert.ok(contrast.current.ratio >= 0);
      assert.ok(contrast.suggestions.length > 0);
      assert.ok(contrast.suggestions[0]!.ratio >= contrast.current.ratio);
    });

    await t.test("verifies exports and validates a save file", async () => {
      await session.exportAll({outDir: exportDir});
      const verified = await session.verifyExports({outDir: exportDir});
      assert.equal(verified.checked, 7);
      assert.equal(verified.verified, 7);
      assert.equal(verified.missing, 0);
      assert.equal(verified.mismatched, 0);

      const current = await session.status();
      await session.saveState(validatePath);
      const validation = await session.validateSaveFile(validatePath);
      assert.equal(validation.valid, true);
      assert.equal(validation.error, null);
      assert.ok(validation.bytes != null && validation.bytes > 0);
      assert.ok(validation.changeGroups >= 0);
      assert.ok(validation.contentKeys.includes("changeGroups"));
      assert.ok(current.revision.length > 0);
    });

    await t.test("manages an active module", async () => {
      const status = await session.status();
      const name = `WF6 Module ${Date.now().toString(36)}`;
      const saved = await session.savePreset({
        name,
        description: "workflow6",
        tags: [3],
        expectedRevision: status.revision,
        confirm: "SAVE",
      });
      presetId = saved.presetId;
      try {
        const applied = await session.applyPreset({presetId, expectedRevision: status.revision});
        assert.ok(applied.activePresets.includes(presetId));

        const active = await session.listActivePresets();
        assert.ok(active.activePresets.some((preset) => preset.saveStateName === presetId));

        const reordered = await session.reorderPresets({
          order: active.allPresets.map((preset) => preset.saveStateName),
          expectedRevision: (await session.status()).revision,
        });
        assert.ok(reordered.order.includes(presetId));

        const hidden = await session.setPresetHidden({
          presetId,
          hidden: true,
          expectedRevision: (await session.status()).revision,
        });
        assert.equal(hidden.hidden, true);
        assert.ok(hidden.hiddenPresets.includes(presetId));

        const shown = await session.setPresetHidden({
          presetId,
          hidden: false,
          expectedRevision: (await session.status()).revision,
        });
        assert.equal(shown.hidden, false);
        assert.ok(shown.activePresets.includes(presetId));

        const metadata = await session.updatePresetMetadata({
          presetId,
          description: "workflow6 updated",
          tags: [3, 7],
          expectedIterationCount: saved.iterationCount,
          confirm: "UPDATE",
        });
        assert.equal(metadata.description, "workflow6 updated");
        assert.deepEqual(metadata.tags, ["3", "7"]);

        const published = await session.updatePresetMetadata({
          presetId,
          isPublic: true,
          expectedIterationCount: metadata.iterationCount,
          confirm: "UPDATE",
        });
        assert.equal(published.isPublic, true);
        const unpublished = await session.updatePresetMetadata({
          presetId,
          isPublic: false,
          expectedIterationCount: published.iterationCount,
          confirm: "UPDATE",
        });
        assert.equal(unpublished.isPublic, false);

        const sharing = await session.presetSharing(presetId);
        assert.ok(sharing.link.length > 0);

        const removed = await session.removePreset({
          presetId,
          expectedRevision: (await session.status()).revision,
        });
        assert.equal(removed.activePresets.includes(presetId), false);
        await session.deletePreset({
          presetId,
          expectedIterationCount: unpublished.iterationCount,
          confirm: "DELETE",
        });
        presetId = null;
      } catch (error) {
        throw error;
      }
    });

    await t.test("setGame is a no-op for the current game", async () => {
      const games = await session.listGames();
      const current = games.current === "Poe1" ? "Poe1" : "Poe2";
      const result = await session.setGame({
        game: current,
        expectedRevision: (await session.status()).revision,
      });
      assert.equal(result.game, current);
    });
  } finally {
    if (customEntryId) {
      try { await removeCustomRule(session, customEntryId); } catch { /* best effort */ }
    }
    if (presetId) {
      try {
        const active = await session.listActivePresets();
        if (active.allPresets.some((preset) => preset.saveStateName === presetId)) {
          await session.removePreset({presetId, expectedRevision: (await session.status()).revision});
        }
      } catch { /* best effort */ }
      try {
        await session.deletePreset({presetId, expectedIterationCount: 0, confirm: "DELETE"});
      } catch { /* best effort */ }
    }
    if (savedRevision) {
      try {
        const current = await session.status();
        if (current.revision !== savedRevision) {
          await session.loadState(backupPath, current.revision, {allowBaseMismatch: true});
        }
      } catch { /* best effort */ }
    }
    await rm(backupPath, {force: true});
    await rm(validatePath, {force: true});
    await rm(exportDir, {recursive: true, force: true});
    cdp.close();
  }
});
