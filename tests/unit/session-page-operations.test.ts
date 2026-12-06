import test from "node:test";
import assert from "node:assert/strict";
import {copyFile, mkdir, mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {readSaveStateFile} from "../../src/filterblade/stateIO.js";
import {revisionOf} from "../../src/core/revision.js";
import {StateStore} from "../../src/state/store.js";

const fixture = path.resolve("tests/fixtures/start.filterBladeSaveFile");

type FakeContext = {state: Record<string, unknown>; revision: string};

type FakeOptions = {
  loadState?: (args: unknown[], context: FakeContext) => Promise<unknown>;
  myFiltersSave?: (args: unknown[]) => Promise<unknown>;
  applyEdits?: (args: unknown[]) => Promise<unknown>;
  operationState?: () => {busy: boolean; opId: string | null};
};

async function withSession(
  fn: (
    session: FilterBladeSession,
    state: Record<string, unknown>,
    calls: string[],
    savePath: string,
  ) => Promise<void>,
  options: FakeOptions = {},
): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-page-ops-"));
  try {
    const savePath = path.join(root, "state", "fixture.filterBladeSaveFile");
    await mkdir(path.dirname(savePath), {recursive: true});
    await copyFile(fixture, savePath);
    const parsed = await readSaveStateFile(fixture);
    const state = parsed.outer;
    const revision = revisionOf(state);
    const calls: string[] = [];
    const bridge = {
      async call(method: string, args: unknown[] = []): Promise<unknown> {
        calls.push(method);
        if (method === "getState") return state;
        if (method === "operationState") {
          return options.operationState ? options.operationState() : {busy: false, opId: null};
        }
        if (method === "status") {
          return {
            loggedIn: true,
            userName: "tester",
            filterName: "NeverSink",
            strictness: "Semi-Strict",
            style: "Normal",
            changeCount: 0,
            saveLoaded: true,
            customizerLoaded: true,
            customRuleCount: 0,
            sectionCount: 0,
            revision,
            appVersion: "test",
            filterVersion: "0.10.4a.2026.333.13",
            optionFileVersion: "test",
          };
        }
        if (method === "listRules") return {rules: [], nextCursor: null};
        if (method === "loadState") {
          return options.loadState
            ? options.loadState(args, {state, revision})
            : {revision, changeCount: 0, saveState: state};
        }
        if (method === "myFiltersSave") {
          return options.myFiltersSave ? options.myFiltersSave(args) : {saveStateName: "saved", iterationCount: 0, revision};
        }
        if (method === "applyEdits") {
          return options.applyEdits
            ? options.applyEdits(args)
            : {error: {code: "SHOULD_NOT_BE_CALLED"}};
        }
        throw new Error(`UNEXPECTED_BRIDGE_CALL: ${method}`);
      },
      async fingerprint() {
        return {
          value: "sha256:test",
          appVersion: "test",
          filterVersion: "test",
          optionFileVersion: "test",
          indexToFilterIdentifier: [],
        };
      },
    } as unknown as Bridge;
    const session = new FilterBladeSession(bridge, new StateStore(root));
    await fn(session, state, calls, savePath);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

test("diff uses the persisted base after a restart", async () => {
  await withSession(async (session, state) => {
    const revision = revisionOf(state);
    const store = (session as unknown as {store: StateStore}).store;
    const snapshot = await store.saveSnapshot(state, {
      label: "pre-edit",
      tool: "fb_edit_rules",
      parentRevision: null,
    });
    await store.writeDiffBase(snapshot.revision);

    const diff = await session.diff({});
    assert.equal(diff.fromRevision, revision);
    assert.deepEqual(diff.changes, []);
  });
});

test("reconcile restores a pending self-test snapshot", async () => {
  await withSession(async (session, state, calls) => {
    const revision = revisionOf(state);
    const store = (session as unknown as {store: StateStore}).store;
    const snapshot = await store.saveSnapshot(state, {
      label: "pre-self-test",
      tool: "fb_self_test",
      parentRevision: revision,
    });
    await store.writePendingSelfTest({snapshotId: snapshot.id, startedAt: new Date().toISOString()});
    (state as Record<string, unknown>).goldenFixtureLoaded = true;

    const recovery = await session.reconcileOperations();
    assert.deepEqual(recovery.recoveredSelfTests, [snapshot.id]);
    assert.equal(await store.readPendingSelfTest(), null);
    assert.ok(calls.includes("loadState"));
  }, {
    loadState: async (args) => {
      const restored = JSON.parse(String(args[0])) as Record<string, unknown>;
      return {revision: revisionOf(restored), changeCount: 0, saveState: restored};
    },
  });
});

test("reconcile leaves an operation that this process still owns open", async () => {
  await withSession(async (session, state) => {
    const revision = revisionOf(state);
    const operations = (session as unknown as {
      operations: {
        begin: (input: Record<string, unknown>) => Promise<{record: {opId: string}}>;
        markApplying: (opId: string) => Promise<void>;
      };
      activeOperations: Set<string>;
    }).operations;
    const active = (session as unknown as {activeOperations: Set<string>}).activeOperations;
    const started = await operations.begin({
      tool: "fb_edit_rules",
      requestHash: "live-operation",
      expectedRevision: revision,
      preRevision: revision,
    });
    await operations.markApplying(started.record.opId);
    active.add(started.record.opId);

    const recovery = await session.reconcileOperations();
    assert.deepEqual(recovery.reconciled, []);
    assert.equal((await session.getOperation(started.record.opId)).phase, "applying");
  });
});

test("reconcile restores the pre snapshot of an interrupted dry run", async () => {
  await withSession(async (session, state) => {
    const revision = revisionOf(state);
    const store = (session as unknown as {store: StateStore}).store;
    const operations = (session as unknown as {
      operations: {
        begin: (input: Record<string, unknown>) => Promise<{record: {opId: string}}>;
        attachSnapshot: (opId: string, snapshotId: string) => Promise<void>;
        markApplying: (opId: string) => Promise<void>;
      };
    }).operations;
    const snapshot = await store.saveSnapshot(state, {
      label: "pre-edit",
      tool: "fb_edit_rules",
      parentRevision: null,
    });
    const started = await operations.begin({
      tool: "fb_edit_rules",
      requestHash: "dry-run",
      expectedRevision: revision,
      preRevision: revision,
      dryRun: true,
    });
    await operations.attachSnapshot(started.record.opId, snapshot.id);
    await operations.markApplying(started.record.opId);
    (state as Record<string, unknown>).interruptedProbe = true;

    const recovery = await session.reconcileOperations();
    assert.deepEqual(recovery.recoveredDryRuns, [started.record.opId]);
    const record = (await session.listOperations(5)).find((entry) => entry.opId === started.record.opId);
    assert.equal(record?.phase, "rolled_back");
  }, {
    loadState: async (args) => {
      const restored = JSON.parse(String(args[0])) as Record<string, unknown>;
      return {revision: revisionOf(restored), changeCount: 0, saveState: restored};
    },
  });
});

test("a local failure after a load leaves an applied checkpoint", async () => {
  await withSession(async (session, state, _calls, savePath) => {
    const revision = revisionOf(state);
    (session as unknown as {store: {writeCurrent: () => Promise<void>}}).store.writeCurrent = async () => {
      throw new Error("DISK_FULL");
    };
    await assert.rejects(
      () => session.loadState(savePath, revision, {allowBaseMismatch: true}),
      /DISK_FULL/,
    );
    const operation = (await session.listOperations(5))[0];
    assert.equal(operation?.tool, "fb_load_state");
    assert.equal(operation?.phase, "applied");
    assert.equal(operation?.postRevision, revision);
    await session.reconcileOperations();
    const reconciled = (await session.listOperations(5))[0];
    assert.equal(reconciled?.phase, "committed");
  });
});

test("an ambiguous cloud save stays unknown and blocks a retry", async () => {
  await withSession(async (session, state) => {
    const revision = revisionOf(state);
    await assert.rejects(
      () => session.myFiltersSave(
        {mode: "create", name: "Test", expectedRevision: revision},
        "cloud-key",
      ),
      /MY_FILTERS_SAVE_FAILED/,
    );
    const operation = (await session.listOperations(5))[0];
    assert.equal(operation?.tool, "fb_my_filters_save");
    assert.equal(operation?.phase, "unknown");
    await assert.rejects(
      () => session.myFiltersSave(
        {mode: "create", name: "Test", expectedRevision: revision},
        "cloud-key",
      ),
      /RECOVERY_REQUIRED/,
    );
  }, {
    myFiltersSave: async () => ({error: {code: "MY_FILTERS_SAVE_FAILED", message: "connection reset"}}),
  });
});

test("a timed-out load keeps the page busy and its unknown record open", async () => {
  let busy = false;
  let loadCalls = 0;
  await withSession(async (session, state, _calls, savePath) => {
    const revision = revisionOf(state);
    await assert.rejects(
      () => session.loadState(savePath, revision, {allowBaseMismatch: true, idempotencyKey: "timeout-key"}),
      /CDP_TIMEOUT/,
    );
    assert.equal(loadCalls, 1);
    let operation = (await session.listOperations(5))[0];
    assert.equal(operation?.phase, "unknown");
    await assert.rejects(
      () => session.loadState(savePath, revision, {allowBaseMismatch: true, idempotencyKey: "timeout-key"}),
      /OPERATION_IN_PROGRESS/,
    );
    busy = false;
    await assert.rejects(
      () => session.loadState(savePath, revision, {allowBaseMismatch: true, idempotencyKey: "timeout-key"}),
      /RECOVERY_REQUIRED/,
    );
    operation = (await session.listOperations(5))[0];
    assert.equal(operation?.phase, "unknown");
    assert.equal(loadCalls, 1);
  }, {
    operationState: () => ({busy, opId: busy ? "live-op" : null}),
    loadState: async () => {
      loadCalls++;
      busy = true;
      throw new Error("CDP_TIMEOUT: page did not answer");
    },
  });
});

test("a bridge-reported pre-apply conflict is terminal failed", async () => {
  await withSession(async (session, state) => {
    const revision = revisionOf(state);
    await assert.rejects(
      () => session.myFiltersSave(
        {mode: "update", name: "Test", saveStateName: "saved", expectedIterationCount: 9, expectedRevision: revision},
        "conflict-key",
      ),
      /CLOUD_CONFLICT/,
    );
    const operation = (await session.listOperations(5))[0];
    assert.equal(operation?.tool, "fb_my_filters_save");
    assert.equal(operation?.phase, "failed");
  }, {
    myFiltersSave: async () => ({error: {code: "CLOUD_CONFLICT", details: {expected: 9, actual: 1}}}),
  });
});

test("bridge pre-apply edit errors are terminal failed", async () => {
  const codes = [
    "EDIT_TARGET_REQUIRED",
    "EDIT_EMPTY",
    "STYLE_COMBO_ACTIVE",
    "STYLE_COMBO_CONFLICT",
    "STYLE_COMBO_NOT_FOUND",
    "RULE_NOT_EDITABLE",
    "RULE_MISMATCH",
    "DUPLICATE_TARGET",
    "APPEARANCE_VALUE_INVALID",
    "APPEARANCE_OPTIONS_UNAVAILABLE",
  ];
  for (const code of codes) {
    await withSession(async (session, state) => {
      const revision = revisionOf(state);
      await assert.rejects(
        () => session.editRules({
          expectedRevision: revision,
          edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
        }),
        new RegExp(code),
      );
      const operation = (await session.listOperations(5))[0];
      assert.equal(operation?.tool, "fb_edit_rules");
      assert.equal(operation?.phase, "failed");
      assert.equal((await session.status()).recoveryRequired, false);
    }, {
      applyEdits: async () => ({error: {code}}),
    });
  }
});

test("an async load returns an operation id before the page finishes", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loadCalls = 0;
  let finished = false;
  await withSession(async (session, state, _calls, savePath) => {
    const revision = revisionOf(state);
    const started = await session.startLoadState(savePath, revision, {
      allowBaseMismatch: true,
      idempotencyKey: "async-load",
    });
    try {
      assert.equal(started.tool, "fb_load_state");
      assert.equal(started.reused, false);
      assert.equal(finished, false);
      const pending = await session.getOperation(started.operationId);
      assert.ok(pending.phase === "prepared" || pending.phase === "applying");
      assert.equal(pending.running, true);

      const again = await session.startLoadState(savePath, revision, {
        allowBaseMismatch: true,
        idempotencyKey: "async-load",
      });
      assert.equal(again.operationId, started.operationId);
      assert.equal(again.reused, true);

      await assert.rejects(
        () => session.startLoadState(savePath, revision, {
          allowBaseMismatch: true,
          idempotencyKey: "other-load",
        }),
        /OPERATION_IN_PROGRESS/,
      );
      await assert.rejects(
        () => session.startLoadState("other.filterBladeSaveFile", revision, {
          allowBaseMismatch: true,
          idempotencyKey: "async-load",
        }),
        /IDEMPOTENCY_KEY_REUSED/,
      );
      await assert.rejects(
        () => session.saveState(),
        /OPERATION_IN_PROGRESS/,
      );
      await assert.rejects(
        () => session.selfTest(),
        /OPERATION_IN_PROGRESS/,
      );
      await assert.rejects(
        () => session.open(),
        /OPERATION_IN_PROGRESS/,
      );
      await assert.rejects(
        () => session.recoverOperation(started.operationId, "rolled_back", "RECOVER"),
        /OPERATION_IN_PROGRESS/,
      );
      const during = await session.status();
      assert.equal(during.pendingOperation?.inProgress, true);
      assert.equal(during.recoveryRequired, false);

      const timed = await session.waitOperation(started.operationId, 25, 50);
      assert.notEqual(timed.phase, "committed");
      assert.equal(timed.running, true);
    } finally {
      release();
      await session.waitOperation(started.operationId, 5_000, 25).catch(() => undefined);
    }

    const done = await session.waitOperation(started.operationId, 5_000, 25);
    assert.equal(done.phase, "committed");
    assert.equal(done.running, false);
    assert.equal((done.result as {revision: string}).revision, revision);
    assert.equal(loadCalls, 1);

    const replay = await session.startLoadState(savePath, revision, {
      allowBaseMismatch: true,
      idempotencyKey: "async-load",
    });
    assert.equal(replay.operationId, started.operationId);
    assert.equal(replay.reused, true);
    assert.equal(loadCalls, 1);
  }, {
    loadState: async (_args, context) => {
      loadCalls++;
      await gate;
      finished = true;
      return {revision: context.revision, changeCount: 0, saveState: context.state};
    },
  });
});

test("a failed background load stays unknown and is not reused", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loadCalls = 0;
  await withSession(async (session, state, _calls, savePath) => {
    const revision = revisionOf(state);
    const started = await session.startLoadState(savePath, revision, {
      allowBaseMismatch: true,
      idempotencyKey: "bg-fail",
    });
    assert.equal(started.reused, false);
    release();
    const done = await session.waitOperation(started.operationId, 5_000, 25);
    assert.equal(done.phase, "unknown");
    assert.equal(done.running, false);
    await assert.rejects(
      () => session.startLoadState(savePath, revision, {
        allowBaseMismatch: true,
        idempotencyKey: "bg-fail",
      }),
      /RECOVERY_REQUIRED/,
    );
    assert.equal(loadCalls, 1);
  }, {
    loadState: async () => {
      loadCalls++;
      await gate;
      throw new Error("CDP_TIMEOUT: load failed");
    },
  });
});

test("a pre-send revision failure is terminal failed", async () => {
  let loadCalls = 0;
  await withSession(async (session, _state, _calls, savePath) => {
    const wrong = `sha256:${"0".repeat(64)}`;
    await assert.rejects(
      () => session.loadState(savePath, wrong, {allowBaseMismatch: true, idempotencyKey: "stale-key"}),
      /STATE_CHANGED/,
    );
    const operation = (await session.listOperations(5))[0];
    assert.equal(operation?.phase, "failed");
    assert.equal(loadCalls, 0);
  }, {
    loadState: async () => {
      loadCalls++;
      throw new Error("SHOULD_NOT_BE_CALLED");
    },
  });
});
