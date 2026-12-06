import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {Bridge} from "../../src/filterblade/bridge.js";
import type {FingerprintGate} from "../../src/filterblade/fingerprint.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

function refusingBridge(): Bridge {
  return {
    async call() {
      throw new Error("BRIDGE_CALLED");
    },
    async inject() {
      throw new Error("BRIDGE_CALLED");
    },
    async fingerprint() {
      return {value: "sha256:test", appVersion: null, filterVersion: null, optionFileVersion: null, indexToFilterIdentifier: []};
    },
    async selfCheck() {
      return {ok: true, missing: [], appVersion: null, filterVersion: null, optionFileVersion: null};
    },
    async focus() {
      throw new Error("BRIDGE_CALLED");
    },
  } as unknown as Bridge;
}

function unverifiedGate(): FingerprintGate {
  return {
    async ensureWritable() {
      throw new Error("APP_CHANGED_UNVERIFIED");
    },
    async status() {
      return {
        fingerprint: {
          value: "sha256:test",
          appVersion: null,
          filterVersion: null,
          optionFileVersion: null,
          indexToFilterIdentifier: [],
        },
        verified: false,
      };
    },
  } as unknown as FingerprintGate;
}

test("every state-changing path refuses an unverified fingerprint", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-guard-"));
  try {
    const session = new FilterBladeSession(refusingBridge(), new StateStore(root), {
      fingerprintGate: unverifiedGate(),
    });
    await assert.rejects(
      () => session.editRules({expectedRevision: "sha256:test", edits: [{id: "rule", visibility: "Hide"}]}),
      /APP_CHANGED_UNVERIFIED/,
    );
    await assert.rejects(() => session.loadState("missing.filterBladeSaveFile", "sha256:test"), /APP_CHANGED_UNVERIFIED/);
    await assert.rejects(() => session.revert("snapshot", "sha256:test"), /APP_CHANGED_UNVERIFIED/);
    await assert.rejects(() => session.exportAll(), /APP_CHANGED_UNVERIFIED/);
    await assert.rejects(() => session.myFiltersLoad("saved", "sha256:test", 0), /APP_CHANGED_UNVERIFIED/);
    await assert.rejects(
      () => session.myFiltersSave({mode: "create", name: "test", expectedRevision: "sha256:test"}),
      /APP_CHANGED_UNVERIFIED/,
    );
    await assert.rejects(
      () => session.myFiltersDelete("saved", "sha256:test", 0, "DELETE"),
      /APP_CHANGED_UNVERIFIED/,
    );
    await assert.rejects(() => session.setStrictness("Soft", "sha256:test"), /APP_CHANGED_UNVERIFIED/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("self-test stops when the bridge self-check fails", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-guard-selftest-"));
  try {
    const bridge = {
      ...(refusingBridge() as unknown as Record<string, unknown>),
      async selfCheck() {
        return {ok: false, missing: ["VisualEditor"], appVersion: null, filterVersion: null, optionFileVersion: null};
      },
    } as unknown as Bridge;
    const session = new FilterBladeSession(bridge, new StateStore(root));
    const result = await session.selfTest();
    assert.equal(result.ok, false);
    assert.equal(result.restored, false);
    assert.match(result.reason ?? "", /SELF_CHECK_FAILED/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("mutations refuse more than one FilterBlade tab", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-guard-tabs-"));
  try {
    const session = new FilterBladeSession(refusingBridge(), new StateStore(root), {
      tabCheck: async () => 2,
    });
    await assert.rejects(
      () => session.editRules({expectedRevision: "sha256:test", edits: [{id: "rule", visibility: "Hide"}]}),
      /MULTIPLE_APP_TABS/,
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
