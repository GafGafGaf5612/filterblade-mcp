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

test("tier list write contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-tier-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-tier-project-"));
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
    const tier1 = 355;
    const tier3 = 357;
    const item = "Ring";

    await t.test("serializes concurrent tiering mutations", async () => {
      const before = await session.status();
      const first = session.editTierList({
        expectedRevision: before.revision,
        tierListId: listId,
        ops: [{op: "move", items: [item], targetTier: "t3", targetEntryId: tier3}],
      });
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "lock", items: ["Diamond"], locked: false}],
        }),
        /OPERATION_IN_PROGRESS/,
      );
      await first;
      await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "move", items: [item], targetTier: "t1", targetEntryId: tier1}],
      });
    });

    await t.test("dry run moves and restores the item", async () => {
      const before = await session.status();
      const result = await session.editTierList({
        expectedRevision: before.revision,
        tierListId: listId,
        dryRun: true,
        ops: [{op: "move", items: [item], targetEntryId: tier3}],
      });
      assert.equal(result.dryRun, true);
      assert.deepEqual(result.changes, [{
        baseType: item,
        from: {entryId: String(tier1), tier: "t1", locked: true},
        to: {entryId: String(tier3), tier: "t3", locked: true},
      }]);
      const after = await session.getTierList(listId);
      assert.ok(after.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes(item));
      assert.equal(after.entries.find((entry) => entry.entryId === String(tier3))?.baseTypes.includes(item), false);
    });

    await t.test("moves between tiers and preserves the lock", async () => {
      const before = await session.status();
      const moved = await session.editTierList({
        expectedRevision: before.revision,
        tierListId: listId,
        ops: [{op: "move", items: [item], targetTier: "t3", targetEntryId: tier3}],
      });
      assert.deepEqual(moved.changes, [{
        baseType: item,
        from: {entryId: String(tier1), tier: "t1", locked: true},
        to: {entryId: String(tier3), tier: "t3", locked: true},
      }]);
      const after = await session.getTierList(listId);
      const source = after.entries.find((entry) => entry.entryId === String(tier1))!;
      const destination = after.entries.find((entry) => entry.entryId === String(tier3))!;
      assert.equal(source.baseTypes.includes(item), false);
      assert.ok(destination.baseTypes.includes(item));
      assert.ok(destination.lockedBaseTypes.includes(item));

      const back = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "move", items: [item], targetTier: "t1", targetEntryId: tier1}],
      });
      assert.equal(back.changes[0]?.to.entryId, String(tier1));
      const restored = await session.getTierList(listId);
      assert.ok(restored.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes(item));
    });

    await t.test("locks and unlocks without moving", async () => {
      const before = await session.status();
      const unlocked = await session.editTierList({
        expectedRevision: before.revision,
        tierListId: listId,
        ops: [{op: "lock", items: ["Diamond"], locked: false}],
      });
      assert.deepEqual(unlocked.changes, [{
        baseType: "Diamond",
        from: {entryId: String(tier1), tier: "t1", locked: true},
        to: {entryId: String(tier1), tier: "t1", locked: false},
      }]);
      const again = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "lock", items: ["Diamond"], locked: true}],
      });
      assert.equal(again.changes[0]?.to.locked, true);
    });

    await t.test("persists lock removals through a reload", async () => {
      await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "lock", items: ["Diamond"], locked: false}],
      });
      await cdp!.evaluate(
        "gFilterBlade.fileSelectionHandler.handleCustomFile(JSON.stringify(gFilterBlade.changeStorage.getAutoSave()), 'saveFile')",
      );
      assert.equal((await session.getTierList(listId)).lockedItems.includes("Diamond"), false);

      await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "lock", items: ["Diamond"], locked: true}],
      });
      await cdp!.evaluate(
        "gFilterBlade.fileSelectionHandler.handleCustomFile(JSON.stringify(gFilterBlade.changeStorage.getAutoSave()), 'saveFile')",
      );
      assert.equal((await session.getTierList(listId)).lockedItems.includes("Diamond"), true);
    });

    await t.test("adds to a tier and removes to the hidden tier", async () => {
      const added = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "add", items: ["Mageblood"], targetTier: "t1", targetEntryId: tier1}],
      });
      assert.equal(added.changes[0]?.from, null);
      assert.equal(added.changes[0]?.to.entryId, String(tier1));

      const removed = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "remove", items: ["Mageblood"]}],
      });
      assert.equal(removed.changes[0]?.to?.entryId, "?UniquesNewTiersHidden");
      const list = await session.getTierList(listId);
      const hidden = list.entries.find((entry) => entry.entryId === "?UniquesNewTiersHidden");
      assert.ok(hidden?.baseTypes.includes("Mageblood"));

      const hiddenRevision = (await session.status()).revision;
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: hiddenRevision,
          tierListId: listId,
          ops: [{op: "remove", items: ["Mageblood"]}],
        }),
        /BASE_TYPE_ALREADY_HIDDEN/,
      );

      await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: listId,
        ops: [{op: "move", items: ["Mageblood"], targetTier: "t1", targetEntryId: tier1}],
      });
    });

    await t.test("rejects unknown, missing, ambiguous, and stale targets", async () => {
      const revision = (await session.status()).revision;
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: listId,
          ops: [{op: "add", items: ["Missing Base"], targetTier: "t1", targetEntryId: tier1}],
        }),
        /BASE_TYPE_NOT_FOUND/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: listId,
          ops: [{op: "move", items: ["Pyrophyte Staff"], targetTier: "t1", targetEntryId: tier1}],
        }),
        /BASE_TYPE_NOT_IN_TIER_LIST/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: 1000094,
          ops: [{op: "add", items: ["Mageblood"], targetTier: ""}],
        }),
        /TIER_TARGET_AMBIGUOUS/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: 1000094,
          ops: [{op: "add", items: ["Mageblood"], targetTier: "", targetEntryId: "?TierRuleANewTier"}],
        }),
        /TIER_TARGET_AMBIGUOUS/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: listId,
          ops: [
            {op: "move", items: [item], targetTier: "t3", targetEntryId: tier3},
            {op: "move", items: [item], targetTier: "t3", targetEntryId: tier3},
          ],
        }),
        /DUPLICATE_TARGET/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: revision,
          tierListId: listId,
          ops: [{op: "move", items: [item], targetTier: "t3", targetEntryId: 999999}],
        }),
        /TIER_TARGET_NOT_FOUND/,
      );
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          tierListId: listId,
          ops: [{op: "lock", items: [item], locked: false}],
        }),
        /STATE_CHANGED/,
      );
    });

    await t.test("add rejects an item that is already in a tier", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "add", items: [item], targetTier: "t3", targetEntryId: tier3}],
        }),
        /BASE_TYPE_ALREADY_IN_TIER_LIST/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("removes a locked item from a hidden-less list and persists the unlock", async () => {
      const locked = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: 1000001,
        ops: [{op: "lock", items: ["Gold Pile"], locked: true}],
      });
      assert.equal(locked.changes[0]?.to.locked, true);
      await cdp!.evaluate(
        "gFilterBlade.fileSelectionHandler.handleCustomFile(JSON.stringify(gFilterBlade.changeStorage.getAutoSave()), 'saveFile')",
      );
      assert.equal((await session.getTierList(1000001)).lockedItems.includes("Gold Pile"), true);

      const removed = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: 1000001,
        ops: [{op: "remove", items: ["Gold Pile"]}],
      });
      assert.equal(removed.changes[0]?.to, null);
      await cdp!.evaluate(
        "gFilterBlade.fileSelectionHandler.handleCustomFile(JSON.stringify(gFilterBlade.changeStorage.getAutoSave()), 'saveFile')",
      );
      const list = await session.getTierList(1000001);
      assert.equal(list.entries.some((entry) => entry.baseTypes.includes("Gold Pile")), false);
      assert.equal(list.lockedItems.includes("Gold Pile"), false);

      const added = await session.editTierList({
        expectedRevision: (await session.status()).revision,
        tierListId: 1000001,
        ops: [{op: "add", items: ["Gold Pile"], targetTier: "stack1", targetEntryId: 900}],
      });
      assert.equal(added.changes[0]?.to.entryId, "900");
    });

    await t.test("a no-op move returns NO_CHANGES", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editTierList({
          expectedRevision: before.revision,
          tierListId: listId,
          ops: [{op: "move", items: [item], targetTier: "t1", targetEntryId: tier1}],
        }),
        /NO_CHANGES/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("a no-op must not hide a content change outside changeGroups", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.mutateNoopContent = true");
      try {
        await assert.rejects(
          () => session.editTierList({
            expectedRevision: before.revision,
            tierListId: listId,
            ops: [{op: "lock", items: [item], locked: true}],
          }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.mutateNoopContent = false");
      }
      assert.equal((await session.status()).revision, before.revision);
      const state = await session.getState() as {saveStateContent: string};
      assert.equal(JSON.parse(state.saveStateContent).strictness.name, "Semi-Strict");
    });

    await t.test("an exception rolls back the whole batch", async () => {
      const before = await session.status();
      await cdp!.evaluate('window.__testState.throwOnTierItem = "Diamond"');
      try {
        await assert.rejects(
          () => session.editTierList({
            expectedRevision: before.revision,
            tierListId: listId,
            ops: [
              {op: "move", items: [item], targetTier: "t3", targetEntryId: tier3},
              {op: "move", items: ["Diamond"], targetTier: "t3", targetEntryId: tier3},
            ],
          }),
          /EDIT_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.throwOnTierItem = null");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const list = await session.getTierList(listId);
      assert.ok(list.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes(item));
      assert.ok(list.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes("Diamond"));
    });

    await t.test("postcondition failure rolls back the batch", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.badTierPostcondition = true");
      try {
        await assert.rejects(
          () => session.editTierList({
            expectedRevision: before.revision,
            tierListId: listId,
            ops: [{op: "move", items: [item], targetTier: "t3", targetEntryId: tier3}],
          }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.badTierPostcondition = false");
      }
      const list = await session.getTierList(listId);
      assert.ok(list.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes(item));
      assert.ok(list.entries.find((entry) => entry.entryId === String(tier1))?.baseTypes.includes("Diamond"));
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

test("btm write contract", {skip: !enabled}, async (t) => {
  const app = await startFakeApp();
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-btm-"));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-btm-project-"));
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

    const baseType = "Pyrophyte Staff";

    await t.test("dry run reports the change and restores the revision", async () => {
      const before = await session.status();
      const result = await session.editBtm({
        expectedRevision: before.revision,
        btmName: "MasterBtmGear",
        dryRun: true,
        ops: [{op: "set", baseType, tier: 2}],
      });
      assert.equal(result.dryRun, true);
      assert.equal(result.revision, before.revision);
      assert.deepEqual(result.changes, [{
        baseType,
        from: {tier: 0, mode: 0},
        to: {tier: 2, mode: 0},
      }]);
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const btm = await session.getBtm("MasterBtmGear");
      assert.equal(btm.changeCount, 0);
    });

    await t.test("rejects a stale revision before writing", async () => {
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: `sha256:${"0".repeat(64)}`,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 2}],
        }),
        /STATE_CHANGED/,
      );
    });

    await t.test("rejects unknown base types, tiers, modes, and duplicate targets", async () => {
      const revision = (await session.status()).revision;
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Missing Base", tier: 1}],
        }),
        /BASE_TYPE_NOT_FOUND/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 5}],
        }),
        /TIER_OUT_OF_RANGE/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Ring", tier: 4}],
        }),
        /TIER_OUT_OF_RANGE/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 1, mode: 1 as unknown as 0}],
        }),
        /BTM_MODE_INVALID/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: revision,
          btmName: "MasterBtmGear",
          ops: [
            {op: "set", baseType, tier: 1},
            {op: "clear", baseType},
          ],
        }),
        /DUPLICATE_TARGET/,
      );
      assert.equal((await session.status()).revision, revision);
    });

    await t.test("rejects an empty target tier before mutation", async () => {
      await cdp!.evaluate(
        "window.__savedOptionRaw = gFilterBlade.optionData.inputFile.raw; gFilterBlade.optionData.inputFile.raw += ' BaseTypeMatrix(\"EmptyTierBtm\", \"1.0\", \"Default\", true, [], [[], [R1Top]]);'",
      );
      try {
        const revision = (await session.status()).revision;
        await assert.rejects(
          () => session.editBtm({
            expectedRevision: revision,
            btmName: "EmptyTierBtm",
            ops: [{op: "set", baseType: "Mageblood", tier: 0}],
          }),
          /TIER_EMPTY/,
        );
        assert.equal((await session.status()).revision, revision);
      } finally {
        await cdp!.evaluate("gFilterBlade.optionData.inputFile.raw = window.__savedOptionRaw");
      }
    });

    await t.test("sets a tier and lock mode, then clears it", async () => {
      const before = await session.status();
      const applied = await session.editBtm({
        expectedRevision: before.revision,
        btmName: "MasterBtmGear",
        ops: [{op: "set", baseType, tier: 2, mode: 2}],
      });
      assert.equal(applied.dryRun, false);
      assert.notEqual(applied.revision, before.revision);
      assert.deepEqual(applied.changes, [{
        baseType,
        from: {tier: 0, mode: 0},
        to: {tier: 2, mode: 2},
      }]);
      const changed = await session.getBtm("MasterBtmGear");
      const entry = changed.changes.find((candidate) => candidate.baseType === baseType);
      assert.deepEqual(entry, {baseType, tier: 2, mode: 2, locked: true});
      assert.equal(changed.lockedCount, 1);

      const cleared = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName: "MasterBtmGear",
        ops: [{op: "clear", baseType}],
      });
      assert.deepEqual(cleared.changes, [{
        baseType,
        from: {tier: 2, mode: 2},
        to: {tier: 0, mode: 0},
      }]);
      const restored = await session.getBtm("MasterBtmGear");
      assert.equal(restored.changes.some((candidate) => candidate.baseType === baseType), false);
      assert.equal(restored.lockedCount, 0);
    });

    await t.test("a no-op set is rejected without changing state", async () => {
      const before = await session.status();
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: before.revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType, tier: 0}],
        }),
        /NO_CHANGES/,
      );
      assert.equal((await session.status()).revision, before.revision);
    });

    await t.test("postcondition failure rolls back the whole batch", async () => {
      const before = await session.status();
      await cdp!.evaluate("window.__testState.badBtmPostcondition = true");
      try {
        await assert.rejects(
          () => session.editBtm({
            expectedRevision: before.revision,
            btmName: "MasterBtmGear",
            ops: [{op: "set", baseType, tier: 3}],
          }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.badBtmPostcondition = false");
      }
      const after = await session.status();
      assert.equal(after.revision, before.revision);
      const btm = await session.getBtm("MasterBtmGear");
      assert.equal(btm.changes.some((candidate) => candidate.baseType === baseType), false);
    });

    await t.test("layer-only and legacy base types are rejected", async () => {
      await cdp!.evaluate("window.__seedBtm()");
      const seeded = await session.status();
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: seeded.revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Unknown Base", tier: 1}],
        }),
        /BASE_TYPE_NOT_APPLICABLE/,
      );
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: seeded.revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Legacy Only", tier: 1}],
        }),
        /BASE_TYPE_NOT_FOUND/,
      );
    });

    await t.test("a no-op set that only removes a redundant layer entry restores the save", async () => {
      await cdp!.evaluate("window.__seedBtm()");
      const before = await session.status();
      const seeded = await session.getBtm("MasterBtmGear");
      assert.equal(seeded.changes.find((change) => change.baseType === "Mageblood")?.tier, 0);
      await assert.rejects(
        () => session.editBtm({
          expectedRevision: before.revision,
          btmName: "MasterBtmGear",
          ops: [{op: "set", baseType: "Mageblood", tier: 0}],
        }),
        /NO_CHANGES/,
      );
      assert.equal((await session.status()).revision, before.revision);
      const restored = await session.getBtm("MasterBtmGear");
      assert.equal(restored.changes.find((change) => change.baseType === "Mageblood")?.tier, 0);
    });

    await t.test("a BTM no-op must not hide a content change outside the BTM layer", async () => {
      await cdp!.evaluate("window.__seedBtm()");
      const before = await session.status();
      await cdp!.evaluate("window.__testState.mutateBtmNoopContent = true");
      try {
        await assert.rejects(
          () => session.editBtm({
            expectedRevision: before.revision,
            btmName: "MasterBtmGear",
            ops: [{op: "set", baseType: "Mageblood", tier: 0}],
          }),
          /POSTCONDITION_FAILED/,
        );
      } finally {
        await cdp!.evaluate("window.__testState.mutateBtmNoopContent = false");
      }
      assert.equal((await session.status()).revision, before.revision);
      const state = await session.getState() as {saveStateContent: string};
      assert.equal(JSON.parse(state.saveStateContent).strictness.name, "Semi-Strict");
    });

    await t.test("merges a write into an existing BTM layer", async () => {
      const before = await session.getBtm("MasterBtmGear");
      const result = await session.editBtm({
        expectedRevision: (await session.status()).revision,
        btmName: "MasterBtmGear",
        ops: [{op: "set", baseType: "Mageblood", tier: 1}],
      });
      assert.deepEqual(result.changes, [{
        baseType: "Mageblood",
        from: {tier: 0, mode: 0},
        to: {tier: 1, mode: 0},
      }]);
      const after = await session.getBtm("MasterBtmGear");
      for (const baseType of ["Gold Pile", "Pyrophyte Staff", "Unknown Base"]) {
        assert.deepEqual(
          after.changes.find((change) => change.baseType === baseType),
          before.changes.find((change) => change.baseType === baseType),
          baseType,
        );
      }
    });

    const operations = await session.listOperations(20);
    assert.equal(operations.some((operation) => operation.tool === "fb_edit_btm" && operation.phase === "unknown"), false);
    assert.equal(operations.some((operation) => operation.tool === "fb_edit_btm" && operation.phase === "committed"), true);
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
    await rm(projectRoot, {recursive: true, force: true});
  }
});
