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

function changesOf(content: unknown): Array<{changeType?: string; changeValue?: Record<string, unknown>}> {
  const groups = (content as {changeGroups?: Array<{groupChanges?: Array<{changeType?: string; changeValue?: Record<string, unknown>}>}>}).changeGroups ?? [];
  return groups.flatMap((group) => group.groupChanges ?? []);
}

test("tier structure contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-tier-structure-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-tier-structure-project-"));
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
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const listId = 1000016;
    const fixedTier = 355;
    const fixedName = "Uniques Tier 1";
    const hiddenTier = "?UniquesNewTiersHidden";

    await t.test("dry-run add validates without mutating", async () => {
      const before = await session.status();
      const beforeList = await session.getTierList(listId);
      const beforeSave = (await session.getState() as {saveStateContent: string}).saveStateContent;

      const result = await session.editTierStructure({
        expectedRevision: before.revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "addTier", name: "D5 Dry Tier"}],
      });

      assert.equal(result.dryRun, true);
      assert.equal(result.revision, before.revision);
      assert.equal(result.createdEntryId ?? null, null);
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeSave);
      assert.equal((await session.getTierList(listId)).entries.length, beforeList.entries.length);
    });

    const added = await session.editTierStructure({
      expectedRevision: (await session.status()).revision,
      tierListId: listId,
      ops: [{op: "addTier", name: "D5 Live Tier"}],
    });
    const createdId = String(added.createdEntryId);
    assert.ok(createdId.startsWith("?UniquesNewTier"));

    await t.test("add creates one custom tier entry and one tier add change", async () => {
      assert.equal(added.dryRun, false);
      assert.deepEqual(added.changes, [{
        entryId: createdId,
        property: "addTier",
        from: null,
        to: {name: "D5 Live Tier", tierListId: String(listId), builderName: "?UniquesNewTier"},
      }]);

      const list = await session.getTierList(listId);
      const entry = list.entries.find((candidate) => candidate.entryId === createdId);
      assert.ok(entry);
      assert.equal(entry.name, "D5 Live Tier");
      assert.deepEqual(entry.baseTypes, []);

      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      const entryChanges = changesOf(content).filter((change) =>
        change.changeValue && String(change.changeValue.entryId) === createdId
      );
      const tierAdds = entryChanges.filter((change) =>
        change.changeType === "tier" && change.changeValue?.operation === "add"
      );
      assert.equal(tierAdds.length, 1);
      assert.equal(tierAdds[0]?.changeValue?.entryBuilderName, "?UniquesNewTier");

      const panel = await cdp!.evaluate(`(() => {
        const group = CustomSet.getGlobalSetGroupManager().groups["${listId}"];
        const panel = Object.values(group.panels).find((candidate) =>
          candidate.filterEntry && String(candidate.filterEntry.entryId) === ${JSON.stringify(createdId)}
        );
        return panel ? {entryId: String(panel.filterEntry.entryId), value: panel.value.slice()} : null;
      })()`);
      assert.deepEqual(panel, {entryId: createdId, value: []});
    });

    await t.test("supports names with HTML-special characters", async () => {
      const specialName = "Crafting & <Currency>";
      const special = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "addTier", name: specialName}],
      });
      const specialId = String(special.createdEntryId);
      assert.equal(special.changes[0]?.to && (special.changes[0].to as {name?: string}).name, specialName);

      const raw = await cdp!.evaluate(`(() => {
        const entry = gFilterBlade.filterData.filterEntries.find((candidate) => String(candidate.entryId) === ${JSON.stringify(specialId)});
        return entry && typeof entry.getMeta === "function" ? entry.getMeta("CustomUserEntryDisplayName") : null;
      })()`);
      assert.equal(raw, specialName);

      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      const displayChange = changesOf(content).find((change) =>
        change.changeType === "conditional" &&
        String(change.changeValue?.entryId) === specialId &&
        (change.changeValue?.identifier as {identifier?: string} | undefined)?.identifier === "CustomUserEntryDisplayName"
      );
      assert.deepEqual(displayChange?.changeValue?.newValue, {newName: specialName});

      await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "removeTier", entryId: specialId}],
      });
    });

    await t.test("rejects unknown lists, hidden builders, and multi-op calls before mutation", async () => {
      const before = await session.status();
      const beforeSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: 999999,
          ops: [{op: "addTier", name: "D5 Unknown"}],
        }),
        /TIER_LIST_NOT_EDITABLE/,
      );
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: 1000094,
          ops: [{op: "addTier", name: "D5 Custom Rule Group"}],
        }),
        /TIER_LIST_NOT_EDITABLE/,
      );
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "addTier", name: "D5 Hidden", builderName: "?UniquesNewTiersHidden"}],
        }),
        /TIER_STRUCTURE_UNSUPPORTED/,
      );
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [
            {op: "addTier", name: "D5 Batch"},
            {op: "renameTier", entryId: fixedTier, name: "D5 Batch Rename"},
          ],
        }),
        /STRUCTURE_BATCH_UNSUPPORTED/,
      );
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "addTier", name: "   "}],
        }),
        /NAME_INVALID/,
      );
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeSave);
      const openAfterInvalidName = (await session.listOperations(50)).filter(
        (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
      );
      assert.deepEqual(openAfterInvalidName, []);
    });

    await t.test("rename updates fixed and custom tier entries without moving items", async () => {
      const before = await session.getTierList(listId);
      const beforePlacements = before.entries.map((entry) => ({
        entryId: entry.entryId,
        baseTypes: entry.baseTypes,
        lockedBaseTypes: entry.lockedBaseTypes,
      }));

      const dry = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "renameTier", entryId: fixedTier, name: "D5 Renamed Fixed"}],
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.changes[0]?.from, fixedName);
      assert.equal((await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name, fixedName);

      const fixed = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "renameTier", entryId: fixedTier, name: "D5 Renamed Fixed"}],
      });
      assert.deepEqual(fixed.changes, [{
        entryId: String(fixedTier),
        property: "renameTier",
        from: fixedName,
        to: "D5 Renamed Fixed",
      }]);
      assert.equal((await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name, "D5 Renamed Fixed");

      const custom = await session.editTierStructure({
        expectedRevision: fixed.revision,
        tierListId: listId,
        ops: [{op: "renameTier", entryId: createdId, name: "D5 Renamed Custom"}],
      });
      assert.equal(custom.changes[0]?.to, "D5 Renamed Custom");

      const after = await session.getTierList(listId);
      assert.deepEqual(
        after.entries.map((entry) => ({
          entryId: entry.entryId,
          baseTypes: entry.baseTypes,
          lockedBaseTypes: entry.lockedBaseTypes,
        })),
        beforePlacements,
      );
      assert.equal(after.entries.find((entry) => entry.entryId === createdId)?.name, "D5 Renamed Custom");

      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      const conditional = changesOf(content).filter((change) =>
        change.changeType === "conditional" &&
        change.changeValue?.identifier &&
        (change.changeValue.identifier as {identifier?: string}).identifier === "CustomUserEntryDisplayName" &&
        [String(fixedTier), createdId].includes(String(change.changeValue?.entryId))
      );
      assert.equal(conditional.length, 2);
    });

    await t.test("a renamed tier entry persists through a reload", async () => {
      await cdp!.evaluate(
        "gFilterBlade.fileSelectionHandler.handleCustomFile(JSON.stringify(gFilterBlade.changeStorage.getAutoSave()), 'saveFile')",
      );
      const list = await session.getTierList(listId);
      const matches = list.entries.filter((entry) => entry.entryId === createdId);
      assert.equal(matches.length, 1);
      assert.equal(matches[0]?.name, "D5 Renamed Custom");
      assert.equal(list.entries.find((entry) => entry.entryId === String(fixedTier))?.name, "D5 Renamed Fixed");

      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      const entryChanges = changesOf(content).filter((change) =>
        change.changeValue && String(change.changeValue.entryId) === createdId
      );
      assert.equal(entryChanges.filter((change) => change.changeType === "tier" && change.changeValue?.operation === "add").length, 1);
      assert.equal(entryChanges.filter((change) =>
        change.changeType === "conditional" &&
        (change.changeValue?.identifier as {identifier?: string} | undefined)?.identifier === "CustomUserEntryDisplayName"
      ).length, 1);
    });

    await t.test("remove rejects fixed and hidden tier entries before mutation", async () => {
      const before = await session.status();
      const beforeSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      const fixedAdderIndex = await cdp!.evaluate(`(() => {
        const builder = gFilterBlade.commandManager.entryBuilderDictionary["?UniquesNewTier"];
        const entry = gFilterBlade.filterData.filterEntries.find((candidate) => String(candidate.entryId) === "${String(fixedTier)}");
        return builder && entry ? builder.elementAdder.getIndexOfEntry(entry) : -1;
      })()`);
      assert.ok(Number(fixedAdderIndex) >= 0, "fixed entry must be in the adder to prove the explicit guard");
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "removeTier", entryId: fixedTier}],
        }),
        /TIER_FIXED_NOT_STRUCTURAL/,
      );
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "removeTier", entryId: hiddenTier}],
        }),
        /TIER_HIDDEN_NOT_DELETABLE/,
      );
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeSave);
      assert.equal((await session.getTierList(listId)).entries.length, 4);
    });

    await t.test("remove refuses a non-empty tier and succeeds after moving the items", async () => {
      const moved = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "move", items: ["Ring"], targetEntryId: createdId}],
      });
      assert.equal(moved.changes[0]?.to?.entryId, createdId);

      const revision = (await session.status()).revision;
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: revision,
          tierListId: listId,
          ops: [{op: "removeTier", entryId: createdId}],
        }),
        (error: Error & {code?: string; details?: {items?: string[]}}) => {
          assert.equal(error.code, "TIER_NOT_EMPTY");
          assert.deepEqual(error.details?.items, ["Ring"]);
          return true;
        },
      );
      assert.equal((await session.status()).revision, revision);

      await session.editTierList({
        expectedRevision: revision,
        tierListId: listId,
        ops: [{op: "move", items: ["Ring"], targetEntryId: fixedTier}],
      });

      const beforeRemoval = await session.getTierList(listId);
      const otherPlacements = beforeRemoval.entries
        .filter((entry) => entry.entryId !== createdId)
        .map((entry) => ({
          entryId: entry.entryId,
          baseTypes: entry.baseTypes,
          lockedBaseTypes: entry.lockedBaseTypes,
        }));

      const dry = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "removeTier", entryId: createdId}],
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.changes[0]?.property, "removeTier");

      const removed = await session.editTierStructure({
        expectedRevision: dry.revision,
        tierListId: listId,
        ops: [{op: "removeTier", entryId: createdId}],
      });
      assert.deepEqual(removed.changes, [{
        entryId: createdId,
        property: "removeTier",
        from: {name: "D5 Renamed Custom", tierListId: String(listId), items: []},
        to: null,
      }]);

      const list = await session.getTierList(listId);
      assert.equal(list.entries.some((entry) => entry.entryId === createdId), false);
      assert.deepEqual(
        list.entries.map((entry) => ({
          entryId: entry.entryId,
          baseTypes: entry.baseTypes,
          lockedBaseTypes: entry.lockedBaseTypes,
        })),
        otherPlacements,
      );
      const panelCount = await cdp!.evaluate(`(() => {
        const group = CustomSet.getGlobalSetGroupManager().groups["${listId}"];
        return Object.values(group.panels).filter((panel) =>
          panel.filterEntry && String(panel.filterEntry.entryId) === ${JSON.stringify(createdId)}
        ).length;
      })()`);
      assert.equal(panelCount, 0);
      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      assert.equal(changesOf(content).some((change) => String(change.changeValue?.entryId) === createdId), false);
    });

    await t.test("removeTier move mode moves items before removing the tier", async () => {
      const added = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "addTier", name: "D5 Move Mode Tier"}],
      });
      const movingId = String(added.createdEntryId);
      await session.editTierList({
        expectedRevision: added.revision,
        tierListId: listId,
        ops: [{op: "move", items: ["Ring"], targetEntryId: movingId}],
      });
      const revision = (await session.status()).revision;
      const dry = await session.editTierStructure({
        expectedRevision: revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "removeTier", entryId: movingId, mode: "move", moveToEntryId: fixedTier}],
      });
      assert.equal(dry.changes[0]?.property, "removeTier");
      assert.deepEqual(dry.changes[0]?.to, {items: ["Ring"], targetEntryId: String(fixedTier), targetTier: "t1"});

      const removed = await session.editTierStructure({
        expectedRevision: dry.revision,
        tierListId: listId,
        ops: [{op: "removeTier", entryId: movingId, mode: "move", moveToEntryId: fixedTier}],
      });
      assert.equal(removed.changes[0]?.property, "removeTier");
      const list = await session.getTierList(listId);
      assert.equal(list.entries.some((entry) => entry.entryId === movingId), false);
      const ring = list.entries.find((entry) => entry.baseTypes.includes("Ring"));
      assert.equal(ring?.entryId, String(fixedTier));
    });

    await t.test("postcondition and throw failures roll back without leaving an open operation", async () => {
      const beforeAdd = await session.status();
      const beforeAddSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      await cdp!.evaluate("window.__testState.failTierStructurePostcondition = true");
      try {
        await assert.rejects(
          () => session.editTierStructure({
            expectedRevision: beforeAdd.revision,
            tierListId: listId,
            ops: [{op: "addTier", name: "D5 Rollback Add"}],
          }),
          (error: Error & {code?: string; details?: {rolledBack?: boolean}}) => {
            assert.equal(error.code, "POSTCONDITION_FAILED");
            assert.equal(error.details?.rolledBack, true);
            return true;
          },
        );
      } finally {
        await cdp!.evaluate("window.__testState.failTierStructurePostcondition = false");
      }
      assert.equal((await session.status()).revision, beforeAdd.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeAddSave);

      const beforeRename = await session.status();
      const beforeRenameSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      const nameBefore = (await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name;
      await cdp!.evaluate("window.__testState.failTierStructurePostcondition = true");
      try {
        await assert.rejects(
          () => session.editTierStructure({
            expectedRevision: beforeRename.revision,
            tierListId: listId,
            ops: [{op: "renameTier", entryId: fixedTier, name: "D5 Rollback Rename"}],
          }),
          (error: Error & {code?: string; details?: {rolledBack?: boolean}}) => {
            assert.equal(error.code, "POSTCONDITION_FAILED");
            assert.equal(error.details?.rolledBack, true);
            return true;
          },
        );
      } finally {
        await cdp!.evaluate("window.__testState.failTierStructurePostcondition = false");
      }
      assert.equal((await session.status()).revision, beforeRename.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeRenameSave);
      assert.equal(
        (await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name,
        nameBefore,
      );

      const throwAdd = await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "addTier", name: "D5 Throw Remove"}],
      });
      const throwId = String(throwAdd.createdEntryId);
      const beforeRemove = await session.status();
      const beforeRemoveSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      await cdp!.evaluate("window.__testState.failTierStructurePostcondition = true");
      try {
        await assert.rejects(
          () => session.editTierStructure({
            expectedRevision: beforeRemove.revision,
            tierListId: listId,
            ops: [{op: "removeTier", entryId: throwId}],
          }),
          (error: Error & {code?: string; details?: {rolledBack?: boolean}}) => {
            assert.equal(error.code, "POSTCONDITION_FAILED");
            assert.equal(error.details?.rolledBack, true);
            return true;
          },
        );
      } finally {
        await cdp!.evaluate("window.__testState.failTierStructurePostcondition = false");
      }
      assert.equal((await session.status()).revision, beforeRemove.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeRemoveSave);
      assert.ok((await session.getTierList(listId)).entries.some((entry) => entry.entryId === throwId));

      const beforeThrow = await session.status();
      const beforeThrowSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      await cdp!.evaluate("window.__testState.throwTierStructureAfterApply = true");
      try {
        await assert.rejects(
          () => session.editTierStructure({
            expectedRevision: beforeThrow.revision,
            tierListId: listId,
            ops: [{op: "addTier", name: "D5 Throw Add"}],
          }),
          (error: Error & {code?: string; details?: {rolledBack?: boolean}}) => {
            assert.equal(error.code, "EDIT_FAILED");
            assert.equal(error.details?.rolledBack, true);
            return true;
          },
        );
      } finally {
        await cdp!.evaluate("window.__testState.throwTierStructureAfterApply = false");
      }
      assert.equal((await session.status()).revision, beforeThrow.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeThrowSave);

      await session.editTierStructure({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "removeTier", entryId: throwId}],
      });

      const open = (await session.listOperations(50)).filter(
        (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
      );
      assert.deepEqual(open, []);
    });

    await t.test("revert restores a renamed tier entry", async () => {
      const before = await session.status();
      const beforeSave = (await session.getState() as {saveStateContent: string}).saveStateContent;
      const nameBefore = (await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name;
      await session.editTierStructure({
        expectedRevision: before.revision,
        tierListId: listId,
        ops: [{op: "renameTier", entryId: fixedTier, name: "D5 Revert Probe"}],
      });
      const snapshots = await session.listSnapshots(200);
      const target = snapshots.find(
        (snapshot) => snapshot.label === "pre-fb_edit_tier_structure" && snapshot.revision === before.revision,
      )?.id;
      assert.ok(target, "no pre-rename tier-structure snapshot");
      await session.revert(target, (await session.status()).revision, `tier-structure-revert-${Date.now()}`);
      assert.equal(
        (await session.getTierList(listId)).entries.find((entry) => entry.entryId === String(fixedTier))?.name,
        nameBefore,
      );
      assert.deepEqual(
        JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent),
        JSON.parse(beforeSave),
      );
    });

    await t.test("rejects stale revisions and an unloaded customizer before mutation", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          tierListId: listId,
          ops: [{op: "addTier", name: "D5 Stale"}],
        }),
        /STATE_CHANGED/,
      );
      assert.equal((await session.status()).revision, before.revision);

      await cdp!.evaluate("gFilterBlade.changeStorage.setCurrentlyActiveSaveState(null)");
      try {
        await assert.rejects(
          () => session.editTierStructure({
            expectedRevision: before.revision,
            tierListId: listId,
            ops: [{op: "addTier", name: "D5 Unloaded"}],
          }),
          /CUSTOMIZER_NOT_LOADED/,
        );
      } finally {
        await cdp!.evaluate(
          "gFilterBlade.changeStorage.setCurrentlyActiveSaveState(gFilterBlade.changeStorage.getAutoSave())",
        );
      }
    });

    const open = (await session.listOperations(50)).filter(
      (operation) => !["committed", "failed", "rolled_back"].includes(operation.phase),
    );
    assert.deepEqual(open, []);
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
