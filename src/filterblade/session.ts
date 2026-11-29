import {rm} from "node:fs/promises";
import path from "node:path";
import {assertInsideProject} from "../core/paths.js";
import {revisionOf} from "../core/revision.js";
import type {SnapshotMeta, StateStore} from "../state/store.js";
import {diffSaveStates, textDiffOfChanges} from "./diff.js";
import {exportVariants, type ExportInput, type ExportResult, type VariantSource} from "./exporter.js";
import {recordVerifiedFingerprint} from "./fingerprint.js";
import {
  compareGoldenFiles,
  expectedGoldenHashes,
  GOLDEN_SAVE_STATE,
  isSaveState,
  type SelfTestResult,
} from "./selftest.js";
import type {
  MyFilterSummary,
  MyFiltersDeleteResult,
  MyFiltersLoadResult,
  MyFiltersSaveInput,
  MyFiltersSaveResult,
} from "./myfilters.js";
import {
  parseSaveState,
  readSaveStateFile,
  saveStateChangeCount,
  saveStateFilterVersion,
  writeSaveStateFile,
} from "./stateIO.js";
import type {Bridge, Fingerprint} from "./bridge.js";
import type {FingerprintGate} from "./fingerprint.js";
import type {
  ChangeDiff,
  EditResult,
  EditRulesInput,
  ListRulesFilter,
  RuleDetails,
  RuleSummary,
  Status,
} from "./types.js";

type BridgeStatus = {
  loggedIn: boolean;
  userName: string | null;
  filterName: string;
  strictness: string;
  style: string;
  changeCount: number;
  revision: string;
  appVersion: string | null;
  filterVersion: string | null;
  optionFileVersion: string | null;
};

type BridgeError = {error: {code: string; message?: string; details?: unknown}};

function isBridgeError(value: unknown): value is BridgeError {
  return value != null && typeof value === "object" && "error" in value;
}

function errorMessage(error: BridgeError["error"]): string {
  const details = error.details == null ? "" : ` ${JSON.stringify(error.details)}`;
  return `${error.code}: ${error.message ?? "bridge error"}${details}`;
}

function unwrap<T>(value: unknown): T {
  if (isBridgeError(value)) throw new Error(errorMessage(value.error));
  return value as T;
}

function unwrapData<T>(value: unknown): T {
  if (isBridgeError(value)) throw new Error(errorMessage(value.error));
  if (value != null && typeof value === "object" && "data" in value) {
    return (value as {data: T}).data;
  }
  return value as T;
}

function changeCountOf(state: unknown): number {
  if (state == null || typeof state !== "object") return 0;
  const meta = (state as {meta_json_string?: unknown}).meta_json_string;
  if (meta != null && typeof meta === "object") {
    const count = (meta as {changeCount?: unknown}).changeCount;
    if (typeof count === "number" && Number.isFinite(count)) return count;
  }
  try {
    return saveStateChangeCount({
      raw: JSON.stringify(state),
      outer: state as Record<string, unknown>,
      content: JSON.parse((state as {saveStateContent?: string}).saveStateContent ?? "{}") as Record<string, unknown>,
    });
  } catch {
    return 0;
  }
}

function strictnessFromSaveState(current: unknown): string | null {
  if (current == null || typeof current !== "object") return null;
  const content = (current as {saveStateContent?: unknown}).saveStateContent;
  if (typeof content !== "string") return null;
  try {
    const parsed = JSON.parse(content) as {strictness?: {name?: string} | string};
    if (typeof parsed.strictness === "string") return parsed.strictness;
    return parsed.strictness?.name ?? null;
  } catch {
    return null;
  }
}

export type SessionOptions = {
  fingerprintGate?: FingerprintGate;
  browser?: "running" | "attached";
  port?: number;
  profile?: string;
  multipleTabs?: boolean;
};

export class FilterBladeSession {
  private lastMutationBaseRevision: string | null = null;

  constructor(
    private readonly bridge: Bridge,
    private readonly store: StateStore,
    private readonly options: SessionOptions = {},
  ) {}

  async status(): Promise<Status> {
    const raw = await this.bridge.call<BridgeStatus>("status");
    const gate = this.options.fingerprintGate;
    let fingerprint: Fingerprint;
    let verified = false;
    if (gate) {
      const result = await gate.status();
      fingerprint = result.fingerprint;
      verified = result.verified;
    } else {
      fingerprint = await this.bridge.fingerprint();
    }

    const current = await this.store.readCurrent();
    const savedRevision = current == null ? null : revisionOf(current);
    const savedStrictness = strictnessFromSaveState(current) ?? raw.strictness;

    let atRiskRules: string[] = [];
    try {
      const page = await this.listRules({hasDelta: true});
      atRiskRules = page.rules.filter((rule) => !rule.activeAtCurrentStrictness).map((rule) => rule.id);
    } catch {
      atRiskRules = [];
    }

    return {
      browser: this.options.browser ?? "running",
      port: this.options.port ?? 0,
      profile: this.options.profile ?? "",
      loggedIn: raw.loggedIn,
      userName: raw.userName,
      filterName: raw.filterName,
      strictness: raw.strictness,
      savedStrictness,
      style: raw.style,
      changeCount: raw.changeCount,
      revision: raw.revision,
      savedRevision,
      unsavedChanges: savedRevision != null && savedRevision !== raw.revision,
      appVersion: raw.appVersion ?? "unknown",
      filterVersion: raw.filterVersion ?? "unknown",
      optionFileVersion: raw.optionFileVersion ?? "unknown",
      fingerprint: fingerprint.value,
      verified,
      multipleTabs: this.options.multipleTabs ?? false,
      locatorStrategy: "exact",
      atRiskRules,
    };
  }

  async open(options: {screen?: string; rule?: string} = {}): Promise<Status> {
    await this.bridge.inject();
    if (options.rule) await this.openRule(options.rule);
    return this.status();
  }

  async openRule(id: string): Promise<void> {
    const result = await this.bridge.call("openRule", [id]);
    unwrap(result);
  }

  async listRules(filter: ListRulesFilter = {}): Promise<{rules: RuleSummary[]; nextCursor: string | null}> {
    const result = await this.bridge.call<{rules: RuleSummary[]; nextCursor: string | null}>("listRules", [filter]);
    return unwrap(result);
  }

  async getRule(id: string): Promise<RuleDetails> {
    const result = await this.bridge.call<RuleDetails>("getRule", [id]);
    return unwrap(result);
  }

  async getState(): Promise<unknown> {
    const result = await this.bridge.call<unknown>("getState");
    return unwrap(result);
  }

  async editRules(input: EditRulesInput): Promise<EditResult> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!Array.isArray(input.edits) || input.edits.length === 0) throw new Error("EDITS_REQUIRED");
    if (this.options.fingerprintGate) await this.options.fingerprintGate.ensureWritable();

    const before = await this.getState();
    const pre = await this.store.saveSnapshot(before, {
      label: "pre-edit",
      tool: "fb_edit_rules",
      parentRevision: null,
    });
    this.lastMutationBaseRevision = pre.revision;

    const raw = await this.bridge.call<
      | {data: {beforeRevision: string; revision: string; changes: ChangeDiff[]; dryRun: boolean; saveState: unknown}}
      | {error: {code: string; message?: string; details?: unknown}}
    >("applyEdits", [
      input.edits,
      {
        expectedRevision: input.expectedRevision,
        allowInactive: input.allowInactive ?? false,
        dryRun: input.dryRun ?? false,
      },
    ]);

    if (isBridgeError(raw)) {
      if (raw.error.code === "STATE_CHANGED") {
        const current = await this.getState();
        await this.store.saveSnapshot(current, {
          label: `human@${new Date().toISOString()}`,
          tool: "fb_edit_rules",
          parentRevision: input.expectedRevision,
        });
      }
      throw new Error(errorMessage(raw.error));
    }

    const data = raw.data;
    if (input.dryRun) {
      return {revision: data.revision, changes: data.changes, snapshot: pre.id, dryRun: true};
    }

    const post = await this.store.saveSnapshot(data.saveState, {
      label: "post-edit",
      tool: "fb_edit_rules",
      parentRevision: pre.revision,
    });
    await this.store.writeCurrent(data.saveState);
    return {revision: data.revision, changes: data.changes, snapshot: post.id, dryRun: false};
  }

  async saveState(path?: string): Promise<{path: string; revision: string; changeCount: number; roundTrip: "ok"}> {
    const state = await this.getState();
    const revision = revisionOf(state);
    const target = path ? assertInsideProject(this.store.root, path) : this.store.currentFile;
    await this.store.writeCurrent(state);
    if (target !== this.store.currentFile) await writeSaveStateFile(target, state);
    await this.store.saveSnapshot(state, {
      label: "save-state",
      tool: "fb_save_state",
      parentRevision: null,
    });
    const reparsed = await readSaveStateFile(target);
    if (revisionOf(reparsed.outer) !== revision) throw new Error("ROUNDTRIP_FAILED");
    return {path: target, revision, changeCount: changeCountOf(state), roundTrip: "ok"};
  }

  async loadState(
    path: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean} = {},
  ): Promise<{revision: string; changeCount: number; warnings: string[]}> {
    const parsed = await readSaveStateFile(assertInsideProject(this.store.root, path));
    const before = await this.status();
    if (before.revision !== expectedRevision) {
      const current = await this.getState();
      await this.store.saveSnapshot(current, {
        label: `human@${new Date().toISOString()}`,
        tool: "fb_load_state",
        parentRevision: expectedRevision,
      });
      throw new Error("STATE_CHANGED");
    }

    const warnings: string[] = [];
    const baseVersion = saveStateFilterVersion(parsed);
    if (baseVersion != null && baseVersion !== before.filterVersion) {
      if (!opts.allowBaseMismatch) {
        throw new Error(`STATE_BASE_MISMATCH: file ${baseVersion}, site ${before.filterVersion}`);
      }
      warnings.push(`base version mismatch: file ${baseVersion}, site ${before.filterVersion}`);
    }

    const current = await this.getState();
    const preLoad = await this.store.saveSnapshot(current, {
      label: "pre-load",
      tool: "fb_load_state",
      parentRevision: expectedRevision,
    });
    this.lastMutationBaseRevision = preLoad.revision;

    const raw = await this.bridge.call<{revision: string; changeCount: number} | BridgeError>("loadState", [
      parsed.raw,
    ]);
    unwrap(raw);
    const after = await this.status();
    if (after.changeCount < before.changeCount) {
      warnings.push(`dropped changes: before ${before.changeCount}, after ${after.changeCount}`);
    }
    await this.store.writeCurrent(parsed.outer);
    return {revision: after.revision, changeCount: after.changeCount, warnings};
  }

  async listSnapshots(limit?: number): Promise<SnapshotMeta[]> {
    return this.store.listSnapshots(limit);
  }

  async diff(input: {fromSnapshotId?: string} = {}): Promise<{
    fromRevision: string;
    toRevision: string;
    changes: ChangeDiff[];
    textDiff: string;
  }> {
    let from: unknown;
    if (input.fromSnapshotId) {
      from = await this.store.readSnapshot(input.fromSnapshotId);
    } else if (this.lastMutationBaseRevision) {
      const base = (await this.store.listSnapshots()).find(
        (snapshot) => snapshot.revision === this.lastMutationBaseRevision,
      );
      if (!base) throw new Error("SNAPSHOT_NOT_FOUND");
      from = await this.store.readSnapshot(base.id);
    } else {
      const latest = (await this.store.listSnapshots(1))[0];
      if (!latest) throw new Error("SNAPSHOT_NOT_FOUND");
      from = await this.store.readSnapshot(latest.id);
    }
    const to = await this.getState();
    const changes = diffSaveStates(from, to);
    return {
      fromRevision: revisionOf(from),
      toRevision: revisionOf(to),
      changes,
      textDiff: textDiffOfChanges(changes),
    };
  }

  async revert(
    snapshotId: string,
    expectedRevision: string,
  ): Promise<{revision: string; changeCount: number; diff: ChangeDiff[]}> {
    const snapshot = await this.store.readSnapshot(snapshotId);
    const before = await this.status();
    if (before.revision !== expectedRevision) {
      const current = await this.getState();
      await this.store.saveSnapshot(current, {
        label: `human@${new Date().toISOString()}`,
        tool: "fb_revert",
        parentRevision: expectedRevision,
      });
      throw new Error("STATE_CHANGED");
    }
    const current = await this.getState();
    const preRevert = await this.store.saveSnapshot(current, {
      label: "pre-revert",
      tool: "fb_revert",
      parentRevision: expectedRevision,
    });
    this.lastMutationBaseRevision = preRevert.revision;
    const raw = await this.bridge.call<{revision: string; changeCount: number} | BridgeError>("loadState", [
      JSON.stringify(snapshot),
    ]);
    unwrap(raw);
    const after = await this.status();
    await this.store.writeCurrent(snapshot);
    return {
      revision: after.revision,
      changeCount: after.changeCount,
      diff: diffSaveStates(current, snapshot),
    };
  }

  private async exportAllInternal(input: ExportInput, tool: string, enforceGate: boolean): Promise<ExportResult> {
    if (enforceGate && this.options.fingerprintGate) await this.options.fingerprintGate.ensureWritable();
    const source = unwrap<VariantSource>(await this.bridge.call<VariantSource | BridgeError>("exportVariants"));
    const result = await exportVariants(this.store.root, source, input);
    await this.store.writeCurrent(source.saveState);
    await this.store.saveSnapshot(source.saveState, {
      label: "export",
      tool,
      parentRevision: null,
    });
    return result;
  }

  async exportAll(input: ExportInput = {}): Promise<ExportResult> {
    return this.exportAllInternal(input, "fb_export_all", true);
  }

  async selfTest(): Promise<SelfTestResult> {
    let outDir: string | null = null;
    let before: unknown = null;
    let expectedHashes: string[] = [];
    let fingerprintValue = "";

    try {
      const fingerprint = this.options.fingerprintGate
        ? (await this.options.fingerprintGate.status()).fingerprint
        : await this.bridge.fingerprint();
      fingerprintValue = fingerprint.value;

      const beforeStatus = await this.status();
      before = await this.getState();
      if (isSaveState(before)) {
        await this.store.saveSnapshot(before, {
          label: "pre-self-test",
          tool: "fb_self_test",
          parentRevision: beforeStatus.revision,
        });
      }

      expectedHashes = await expectedGoldenHashes(this.store.root);
      outDir = path.join(this.store.root, ".data", `self-test-${process.pid}-${Date.now()}`);
      await this.loadState(GOLDEN_SAVE_STATE, (await this.status()).revision);
      const exported = await this.exportAllInternal({outDir}, "fb_self_test", false);
      const comparison = compareGoldenFiles(exported.files, expectedHashes);
      if (!comparison.ok) {
        return {
          ok: false,
          fingerprint: fingerprint.value,
          exportedHashes: comparison.exportedHashes,
          expectedHashes: comparison.expectedHashes,
          reason: "GOLDEN_HASH_MISMATCH",
        };
      }

      await recordVerifiedFingerprint(this.store.root, fingerprint.value);
      return {
        ok: true,
        fingerprint: fingerprint.value,
        exportedHashes: comparison.exportedHashes,
        expectedHashes: comparison.expectedHashes,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = /CDP_|BRIDGE_|DISCONNECTED|TARGET_NOT_FOUND|PAGE_NOT_READY|NOT_INJECTED/.test(message)
        ? `SELF_TEST_REQUIRES_MANUAL: ${message}`
        : `SELF_TEST_FAILED: ${message}`;
      return {ok: false, fingerprint: fingerprintValue, exportedHashes: [], expectedHashes, reason};
    } finally {
      if (outDir) await rm(outDir, {recursive: true, force: true}).catch(() => undefined);
      if (isSaveState(before)) {
        try {
          const raw = await this.bridge.call<{revision: string} | BridgeError>("loadState", [JSON.stringify(before)]);
          unwrap(raw);
          await this.store.writeCurrent(before);
          await this.store.saveSnapshot(before, {
            label: "post-self-test-restore",
            tool: "fb_self_test",
            parentRevision: null,
          });
        } catch {
          // best effort: the verified golden state is still usable
        }
      }
    }
  }

  private async ensureRevision(expected: string, tool: string): Promise<void> {
    const live = await this.status();
    if (live.revision === expected) return;
    const current = await this.getState();
    await this.store.saveSnapshot(current, {
      label: `human@${new Date().toISOString()}`,
      tool,
      parentRevision: expected,
    });
    throw new Error("STATE_CHANGED");
  }

  async myFiltersList(): Promise<MyFilterSummary[]> {
    const result = unwrap<{filters: MyFilterSummary[]}>(await this.bridge.call("myFiltersList"));
    return result.filters;
  }

  async myFiltersLoad(
    saveStateName: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean} = {},
  ): Promise<MyFiltersLoadResult> {
    await this.ensureRevision(expectedRevision, "fb_my_filters_load");
    const found = unwrap<{saveState: unknown}>(await this.bridge.call("myFiltersGet", [saveStateName]));
    const parsed = parseSaveState(JSON.stringify(found.saveState));
    const before = await this.status();
    const warnings: string[] = [];
    const baseVersion = saveStateFilterVersion(parsed);
    if (baseVersion != null && baseVersion !== before.filterVersion) {
      if (!opts.allowBaseMismatch) {
        throw new Error(`STATE_BASE_MISMATCH: cloud ${baseVersion}, site ${before.filterVersion}`);
      }
      warnings.push(`base version mismatch: cloud ${baseVersion}, site ${before.filterVersion}`);
    }

    const current = await this.getState();
    const pre = await this.store.saveSnapshot(current, {
      label: "pre-cloud-load",
      tool: "fb_my_filters_load",
      parentRevision: expectedRevision,
    });
    this.lastMutationBaseRevision = pre.revision;

    const loaded = unwrap<{revision: string; changeCount: number; saveState: unknown}>(
      await this.bridge.call("myFiltersLoad", [saveStateName]),
    );
    const after = await this.status();
    if (after.changeCount < before.changeCount) {
      warnings.push(`dropped changes: before ${before.changeCount}, after ${after.changeCount}`);
    }
    await this.store.writeCurrent(loaded.saveState);
    return {revision: after.revision, changeCount: after.changeCount, warnings};
  }

  async myFiltersSave(input: MyFiltersSaveInput): Promise<MyFiltersSaveResult> {
    await this.ensureRevision(input.expectedRevision, "fb_my_filters_save");
    const current = await this.getState();
    await this.store.saveSnapshot(current, {
      label: "pre-cloud-save",
      tool: "fb_my_filters_save",
      parentRevision: input.expectedRevision,
    });
    const result = unwrap<MyFiltersSaveResult>(await this.bridge.call("myFiltersSave", [input]));
    await this.store.saveSnapshot(current, {
      label: "cloud-save",
      tool: "fb_my_filters_save",
      parentRevision: input.expectedRevision,
    });
    return result;
  }

  async myFiltersDelete(
    saveStateName: string,
    expectedRevision: string,
    confirm: "DELETE",
  ): Promise<MyFiltersDeleteResult> {
    if (confirm !== "DELETE") throw new Error("CONFIRM_REQUIRED");
    await this.ensureRevision(expectedRevision, "fb_my_filters_delete");
    const list = await this.myFiltersList();
    const found = list.find((filter) => filter.saveStateName === saveStateName);
    if (!found) throw new Error(`MY_FILTERS_NOT_FOUND: ${saveStateName}`);

    const cloud = unwrap<{saveState: unknown}>(await this.bridge.call("myFiltersGet", [saveStateName]));
    const safeName = saveStateName.replace(/[^a-z0-9_-]+/gi, "_");
    const backupPath = `${this.store.root}/state/snapshots/cloud-${safeName}-${Date.now()}.filterBladeSaveFile`;
    await writeSaveStateFile(backupPath, cloud.saveState);

    unwrap(await this.bridge.call("myFiltersDelete", [saveStateName, found.iterationCount, "DELETE"]));
    const after = await this.myFiltersList();
    if (after.some((filter) => filter.saveStateName === saveStateName)) {
      throw new Error("MY_FILTERS_DELETE_FAILED: filter still present after delete");
    }
    return {deleted: true, backupPath};
  }

  async setStrictness(level: string): Promise<{strictness: string; levels: string[]; warning: string}> {
    const result = await this.bridge.call<{ok: true; strictness: string; levels: string[]}>("setStrictness", [level]);
    unwrap(result);
    return {
      strictness: level,
      levels: result.levels,
      warning: "This changes the working strictness; fb_save_state will persist it, fb_export_all restores the original.",
    };
  }
}
