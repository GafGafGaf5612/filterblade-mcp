import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {revisionOf} from "../../src/core/revision.js";
import {OperationJournal} from "../../src/state/operationJournal.js";
import {StateStore} from "../../src/state/store.js";

const STATE = {
  display_name: "Test",
  is_preset: false,
  date_modified: 1,
  saveStateContent: JSON.stringify({
    version: 1,
    filterName: "test",
    strictness: {name: "Regular"},
    style: "Normal",
    metaData: {filterVersion: "test"},
    changeGroups: [],
  }),
  meta_json_string: {changeCount: 0, lastGameType: "Poe2"},
  tags: [],
};

const NEXT_STATE = {...STATE, date_modified: 2};

function bridgeFor(mode: "throw" | "rollback" | "success"): Bridge {
  return {
    async call<T>(method: string): Promise<T> {
      if (method === "getState") return STATE as T;
      if (method === "status") {
        return {
          loggedIn: true,
          userName: "tester",
          filterName: "Test",
          strictness: "Regular",
          style: "Normal",
          changeCount: 0,
          saveLoaded: true,
          customizerLoaded: true,
          customRuleCount: 0,
          sectionCount: 0,
          revision: revisionOf(STATE),
          appVersion: "test",
          filterVersion: "test",
          optionFileVersion: "test",
        } as T;
      }
      if (method === "listRules") return {rules: [], nextCursor: null} as T;
      if (method === "operationState") return {busy: false, opId: null} as T;
      if (method === "applyEdits") {
        if (mode === "throw") throw new Error("CDP_TIMEOUT");
        if (mode === "rollback") {
          return {error: {code: "ROLLBACK_FAILED", message: "restore failed", details: {rolledBack: false}}} as T;
        }
        return {
          data: {
            beforeRevision: revisionOf(STATE),
            revision: revisionOf(NEXT_STATE),
            changes: [],
            dryRun: false,
            saveState: NEXT_STATE,
          },
        } as T;
      }
      throw new Error(`unexpected bridge method: ${method}`);
    },
    async fingerprint() {
      return {
        value: "sha256:" + "1".repeat(64),
        appVersion: "test",
        filterVersion: "test",
        optionFileVersion: "test",
        indexToFilterIdentifier: [],
      };
    },
  } as unknown as Bridge;
}

class WriteFailStore extends StateStore {
  async writeCurrent(): Promise<string> {
    throw new Error("WRITE_FAILED");
  }
}

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-session-operations-"));
  try {
    await fn(root);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

test("a thrown edit leaves an unknown operation and blocks new edits", async () => {
  await withRoot(async (root) => {
    const session = new FilterBladeSession(bridgeFor("throw"), new StateStore(root));
    await assert.rejects(
      () => session.editRules({expectedRevision: revisionOf(STATE), edits: [{id: "Uniques Tier 1", visibility: "Hide"}]}),
      /CDP_TIMEOUT/,
    );
    const open = await new OperationJournal(root).listOpen();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.phase, "unknown");
    const status = await session.status();
    assert.equal(status.recoveryRequired, true);
    assert.equal(status.pendingOperation?.phase, "unknown");
  });
});

test("a rollback failure is unknown, not a terminal failure", async () => {
  await withRoot(async (root) => {
    const session = new FilterBladeSession(bridgeFor("rollback"), new StateStore(root));
    await assert.rejects(
      () => session.editRules({expectedRevision: revisionOf(STATE), edits: [{id: "Uniques Tier 1", visibility: "Hide"}]}),
      /ROLLBACK_FAILED/,
    );
    const open = await new OperationJournal(root).listOpen();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.phase, "unknown");
  });
});

test("a local failure after apply leaves a committed-recoverable operation", async () => {
  await withRoot(async (root) => {
    const session = new FilterBladeSession(bridgeFor("success"), new WriteFailStore(root));
    await assert.rejects(
      () => session.editRules({expectedRevision: revisionOf(STATE), edits: [{id: "Uniques Tier 1", visibility: "Hide"}]}),
      /WRITE_FAILED/,
    );
    const journal = new OperationJournal(root);
    const open = await journal.listOpen();
    assert.equal(open.length, 1);
    assert.equal(open[0]?.phase, "applied");
    assert.equal(open[0]?.postRevision, revisionOf(NEXT_STATE));
    await journal.reconcile(revisionOf(NEXT_STATE));
    assert.deepEqual(await journal.listOpen(), []);
    assert.equal((await journal.listRecent(5))[0]?.phase, "committed");
  });
});
