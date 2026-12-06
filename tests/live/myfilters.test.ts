import test from "node:test";
import assert from "node:assert/strict";
import {access, rm} from "node:fs/promises";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1" && process.env.FILTERBLADE_LIVE_MYFILTERS === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live My Filters create, update, load, and delete", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  let created: {saveStateName: string; iterationCount: number} | null = null;
  let duplicateId: string | null = null;
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

    const status = await session.status();
    assert.equal(status.loggedIn, true, "log in in the dedicated browser before running this test");

    const name = `Agent Test ${new Date().toISOString()}`;
    try {
      created = await session.myFiltersSave({
        mode: "create",
        name,
        expectedRevision: status.revision,
      });
      assert.equal(created.iterationCount, 0);

      const updated = await session.myFiltersSave({
        mode: "update",
        name,
        saveStateName: created.saveStateName,
        expectedRevision: status.revision,
        expectedIterationCount: created.iterationCount,
      });
      assert.equal(updated.iterationCount, created.iterationCount + 1);

      const beforeLoad = await session.status();
      const loaded = await session.myFiltersLoad(created.saveStateName, beforeLoad.revision, updated.iterationCount);
      assert.match(loaded.revision, /^sha256:[0-9a-f]{64}$/);

      const list = await session.myFiltersList();
      assert.ok(list.some((filter) => filter.saveStateName === created?.saveStateName));

      const cloudDiff = await session.diffCloud(created.saveStateName);
      assert.match(cloudDiff.cloudRevision, /^sha256:/);
      assert.match(cloudDiff.liveRevision, /^sha256:/);
      assert.ok(Array.isArray(cloudDiff.changes));

      const cloudExport = await session.myFiltersExport({
        saveStateName: created.saveStateName,
        path: "state/live-cloud-export.filterBladeSaveFile",
      });
      assert.ok(cloudExport.bytes > 0);
      await access(cloudExport.path);

      const sharingBefore = await session.myFiltersSharing(created.saveStateName);
      assert.equal(sharingBefore.isPublic, false);
      assert.ok(sharingBefore.shareLink.includes(created.saveStateName));
      const published = await session.myFiltersSetPublic({
        saveStateName: created.saveStateName,
        isPublic: true,
        expectedRevision: (await session.status()).revision,
        expectedIterationCount: updated.iterationCount,
        confirm: "PUBLISH",
      });
      assert.equal(published.isPublic, true);
      assert.equal((await session.myFiltersSharing(created.saveStateName)).isPublic, true);
      const unpublished = await session.myFiltersSetPublic({
        saveStateName: created.saveStateName,
        isPublic: false,
        expectedRevision: (await session.status()).revision,
        expectedIterationCount: published.iterationCount,
        confirm: "UNPUBLISH",
      });
      assert.equal(unpublished.isPublic, false);

      const renamedName = `${name} Renamed`;
      const renameRevision = (await session.status()).revision;
      const renamed = await session.myFiltersRename(
        created.saveStateName,
        renamedName,
        renameRevision,
        unpublished.iterationCount,
      );
      assert.equal(renamed.displayName, renamedName);

      const duplicate = await session.myFiltersDuplicate({
        name: `${name} Copy`,
        sourceSaveStateName: created.saveStateName,
        expectedRevision: (await session.status()).revision,
        confirm: "DUPLICATE",
      });
      duplicateId = duplicate.saveStateName;
      assert.notEqual(duplicate.saveStateName, created.saveStateName);
      const afterCopy = await session.myFiltersList();
      assert.ok(afterCopy.some((filter) => filter.saveStateName === duplicate.saveStateName));
      assert.ok(afterCopy.some((filter) =>
        filter.saveStateName === created?.saveStateName && filter.displayName === renamedName,
      ));
    } finally {
      if (duplicateId) {
        const current = await session.status();
        const duplicateState = (await session.myFiltersList()).find((filter) => filter.saveStateName === duplicateId);
        if (duplicateState) {
          await session.myFiltersDelete(
            duplicateId,
            current.revision,
            duplicateState.iterationCount,
            "DELETE",
          );
        }
        duplicateId = null;
      }
      if (created) {
        const latestMeta = (await session.myFiltersList()).find(
          (filter) => filter.saveStateName === created?.saveStateName,
        );
        const metadata = await session.myFiltersSetMetadata({
          saveStateName: created.saveStateName,
          description: "Agent metadata test",
          tags: [1, 2],
          expectedIterationCount: latestMeta?.iterationCount ?? created.iterationCount,
          confirm: "SAVE",
        });
        assert.equal(metadata.description, "Agent metadata test");
        assert.deepEqual(metadata.tags, [1, 2]);
      }
      if (created) {
        const prune = await session.myFiltersPrune({namePrefix: "Agent Test ", dryRun: true});
        assert.equal(prune.dryRun, true);
        assert.ok(prune.candidates.some((candidate) => candidate.saveStateName === created?.saveStateName));
      }
      if (created) {
        const current = await session.status();
        const latest = (await session.myFiltersList()).find((filter) => filter.saveStateName === created?.saveStateName);
        const deleted = await session.myFiltersDelete(
          created.saveStateName,
          current.revision,
          latest?.iterationCount ?? created.iterationCount,
          "DELETE",
        );
        assert.equal(deleted.deleted, true);
        await access(deleted.backupPath);
        const after = await session.myFiltersList();
        assert.equal(
          after.some((filter) => filter.saveStateName === created?.saveStateName),
          false,
        );
      }
    }
  } finally {
    cdp.close();
    await rm("state/live-cloud-export.filterBladeSaveFile", {force: true});
  }
});
