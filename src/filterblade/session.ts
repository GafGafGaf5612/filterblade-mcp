import {revisionOf} from "../core/revision.js";
import type {StateStore} from "../state/store.js";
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
