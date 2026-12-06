import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {OperationJournal} from "../../src/state/operationJournal.js";
import {StateStore} from "../../src/state/store.js";

test("every non-edit mutation refuses while an operation is open", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-recovery-gate-"));
  const calls: string[] = [];
  const readOnlyBridge = {
    async call(method: string): Promise<unknown> {
      calls.push(method);
      if (method === "getState") return {content: "{}"};
      if (method === "operationState") return {busy: false, opId: null};
      throw new Error(`UNEXPECTED_BRIDGE_CALL: ${method}`);
    },
  } as unknown as Bridge;
  try {
    const journal = new OperationJournal(root);
    const open = await journal.begin({
      tool: "fb_edit_rules",
      requestHash: "gate",
      expectedRevision: "sha256:a",
      preRevision: "sha256:a",
    });
    await journal.markApplying(open.record.opId);
    const session = new FilterBladeSession(readOnlyBridge, new StateStore(root));
    await assert.rejects(() => session.loadState("missing", "sha256:a"), /RECOVERY_REQUIRED/);
    await assert.rejects(() => session.revert("missing", "sha256:a"), /RECOVERY_REQUIRED/);
    await assert.rejects(() => session.setStrictness("Soft", "sha256:test"), /RECOVERY_REQUIRED/);
    await assert.rejects(() => session.exportAll(), /RECOVERY_REQUIRED/);
    await assert.rejects(
      () => session.myFiltersLoad("saved", "sha256:a", 0),
      /RECOVERY_REQUIRED/,
    );
    await assert.rejects(
      () => session.myFiltersSave({mode: "create", name: "test", expectedRevision: "sha256:a"}),
      /RECOVERY_REQUIRED/,
    );
    await assert.rejects(
      () => session.myFiltersDelete("saved", "sha256:a", 0, "DELETE"),
      /RECOVERY_REQUIRED/,
    );
    assert.ok(
      calls.every((method) => method === "getState" || method === "operationState"),
      `unexpected mutation calls: ${calls.join(", ")}`,
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
