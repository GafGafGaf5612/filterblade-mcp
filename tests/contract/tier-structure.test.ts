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
      assert.equal((await session.status()).revision, before.revision);
      assert.equal((await session.getState() as {saveStateContent: string}).saveStateContent, beforeSave);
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
    });

    await t.test("remove rejects fixed and hidden tier entries before mutation", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editTierStructure({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "removeTier", entryId: fixedTier}],
        }),
        /TIER_STRUCTURE_UNSUPPORTED/,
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
      const content = JSON.parse((await session.getState() as {saveStateContent: string}).saveStateContent);
      assert.equal(changesOf(content).some((change) => String(change.changeValue?.entryId) === createdId), false);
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
