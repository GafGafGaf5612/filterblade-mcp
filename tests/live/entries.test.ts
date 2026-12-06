import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {revisionOf} from "../../src/core/revision.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;
const FIXTURE = path.join("tests", "fixtures", "start.filterBladeSaveFile");

test("live entry read model", {skip: !live}, async (t) => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const initial = await session.status();
    const current = await session.listEntries({limit: 1});
    assert.ok(current.total > 0);
    for (const kind of ["custom", "tier", "section"] as const) {
      const page = await session.listEntries({kind, limit: 1});
      if (page.total === 0) continue;
      const details = await session.getEntry(page.entries[0]!.entryId);
      assert.ok(details.conditions.every((condition) =>
        typeof condition.ident === "string" && !["Show", "Hide", "ShowHide"].includes(condition.ident),
      ));
    }
    await session.loadState(FIXTURE, initial.revision, {allowBaseMismatch: true});

    await t.test("catalogs the golden fixture and resolves a real rule", async () => {
      const catalog = await session.listEntries({kind: "catalog", limit: 100});
      assert.ok(catalog.total >= 501);
      assert.equal(catalog.entries.length, 100);
      assert.ok(catalog.entries.every((entry) => entry.kind === "catalog"));
      assert.ok(catalog.entries.some((entry) => entry.styleCombo != null));

      const resolved = await session.resolveEntry("Uniques Tier 1");
      assert.equal(resolved.ambiguous, false);
      assert.ok(resolved.matches[0]?.entryId);
      assert.equal(resolved.matches[0]?.name, "Uniques Tier 1");

      const details = await session.getEntry(resolved.matches[0]!.entryId);
      assert.ok(details.conditions.some((condition) => condition.ident === "Rarity"));
      assert.match(details.raw, /Rarity/);
    });

    await t.test("lints the loaded filter", async () => {
      const lint = await session.lintFilter({maxIssues: 20});
      assert.match(lint.revision, /^sha256:/);
      assert.ok(lint.ruleCount > 0);
      assert.ok(Array.isArray(lint.issues));
      assert.equal(lint.ok, lint.summary.error === 0);
      const fix = await session.fixLint({dryRun: true});
      assert.equal(fix.dryRun, true);
      assert.ok(Array.isArray(fix.planned));
      const styleFix = await session.fixLint({codes: ["LOW_CONTRAST", "INVALID_STYLE_COMBO"], dryRun: true});
      assert.equal(styleFix.dryRun, true);
      assert.ok(Array.isArray(styleFix.planned));
    });

    await t.test("bulk edits a catalog section", async () => {
      const sections = await session.listSections();
      const section = sections.sections.find((candidate) => candidate.entryId != null);
      assert.ok(section != null);
      const result = await session.bulkEditRules({
        target: {section: String(section.entryId), limit: 10},
        style: {fontSize: 42},
        detachStyleCombos: true,
        expectedRevision: (await session.status()).revision,
        dryRun: true,
      });
      assert.ok(result.matched > 0);
    });

    await t.test("reports filter statistics", async () => {
      const stats = await session.filterStats();
      assert.match(stats.revision, /^sha256:/);
      assert.ok(stats.entryCount > 0);
      assert.ok(stats.ruleCount > 0);
      assert.ok(stats.compiled.bytes > 0);
      assert.ok(stats.uniqueBaseTypes > 0);
    });

    await t.test("navigate switches screens and returns to customize", async () => {
      const overview = await session.navigate("overview");
      assert.equal(overview.screen, "overview");
      const customize = await session.navigate("customize");
      assert.equal(customize.screen, "customize");
      assert.ok(customize.status.customizerLoaded);
    });

    await t.test("diffLiveFile compares the live filter with the fixture", async () => {
      const diff = await session.diffLiveFile({path: FIXTURE});
      assert.match(diff.fileRevision, /^sha256:/);
      assert.match(diff.liveRevision, /^sha256:/);
      assert.ok(Array.isArray(diff.changes));
    });

    await t.test("theme dry-run applies and restores the current theme", async () => {
      const before = await session.status();
      const themes = await session.listThemes();
      assert.equal(themes.currentTheme, before.style);
      assert.ok(themes.themes.some((theme) => theme.current));
      const target = themes.themes.find((theme) => !theme.current);
      assert.ok(target);
      const beforeState = await session.getState() as {saveStateContent: string};
      const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
      const dry = await session.setTheme({
        expectedRevision: before.revision,
        theme: target.name,
        dryRun: true,
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.previousTheme, before.style);
      assert.equal(dry.theme, target.name);
      const after = await session.status();
      assert.equal(after.style, before.style);
      const afterState = await session.getState() as {saveStateContent: string};
      assert.equal(revisionOf(JSON.parse(afterState.saveStateContent)), beforeContent);
    });

    await t.test("filter bases list and create dry-run validate a target", async () => {
      const before = await session.status();
      const bases = await session.listFilterBases();
      assert.ok(bases.bases.some((base) => base.current));
      const current = bases.bases.find((base) => base.current);
      assert.ok(current);
      const plan = await session.createFilter({
        expectedRevision: before.revision,
        baseFilter: bases.baseFilter,
        strictness: bases.strictness,
        theme: bases.theme,
        dryRun: true,
      });
      assert.equal(plan.dryRun, true);
      assert.equal(plan.baseFilter, bases.baseFilter);
      assert.equal(plan.previous.baseFilter, bases.baseFilter);
    });

    await t.test("lint reports condition count and line limits", async () => {
      const lint = await session.lintFilter({maxIssues: 200, maxConditions: 1, maxConditionLines: 1});
      assert.ok(lint.issues.some((issue) => issue.code === "CONDITION_LIMIT"));
      assert.ok(lint.issues.some((issue) => issue.code === "CONDITION_LINE_LIMIT"));
    });

    await t.test("simulates drops without changing the revision", async () => {
      const before = await session.status();
      if (!before.saveLoaded) {
        t.skip("no filter save is loaded");
        return;
      }
      const simulated = await session.simulate({count: 10, seed: 12345, areaLevel: 80, limit: 10});
      assert.equal(simulated.total, 10);
      assert.equal(simulated.returned, 10);
      assert.ok(simulated.items.every((item) => item.matched));
      const after = await session.status();
      assert.equal(after.revision, before.revision);
    });

    await t.test("BTM read model reports addable bases and dry-runs an add", async () => {
      const before = await session.status();
      const btm = await session.getBtm("MasterBtmGear");
      assert.ok(btm.acceptedBaseTypeCount > 0);
      assert.ok(btm.totalTiers != null);
      if (btm.unassignedBaseTypes.length === 0) {
        t.skip("no unassigned BTM base types");
        return;
      }
      const baseType = btm.unassignedBaseTypes[0]!;
      const dry = await session.editBtm({
        expectedRevision: before.revision,
        btmName: "MasterBtmGear",
        dryRun: true,
        ops: [{op: "add", baseType, tier: 2}],
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.changes[0]?.baseType, baseType);
      assert.equal(dry.changes[0]?.from.tier, btm.catchallTier);
      const after = await session.getBtm("MasterBtmGear");
      assert.equal(after.changeCount, 0);
    });

    await t.test("bulk edit dry-run matches a tier without changing content", async () => {
      const before = await session.status();
      const beforeState = await session.getState() as {saveStateContent: string};
      const beforeContent = revisionOf(JSON.parse(beforeState.saveStateContent));
      const bulk = await session.bulkEditRules({
        expectedRevision: before.revision,
        target: {tier: "t1", limit: 200},
        style: {textColor: "#ffd700"},
        detachStyleCombos: true,
        dryRun: true,
      });
      assert.equal(bulk.dryRun, true);
      assert.ok(bulk.matched > 0);
      assert.ok(bulk.matched <= 200);
      assert.ok(bulk.changes.length >= bulk.matched);
      const afterState = await session.getState() as {saveStateContent: string};
      assert.equal(revisionOf(JSON.parse(afterState.saveStateContent)), beforeContent);
    });
  } finally {
    cdp.close();
  }
});
