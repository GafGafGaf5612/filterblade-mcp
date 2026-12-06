import {copyFile, mkdir, readFile, rm, stat, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import path from "node:path";
import {z} from "zod";
import {assertInsideProject} from "../core/paths.js";
import {exportBaseName, sanitizeFileComponent} from "../core/naming.js";
import {revisionOf} from "../core/revision.js";
import type {SnapshotMeta, StateStore} from "../state/store.js";
import {diffSaveStates, textDiffOfChanges} from "./diff.js";
import {exportVariants, type ExportInput, type ExportResult, type VariantSource} from "./exporter.js";
import {recordVerifiedFingerprint} from "./fingerprint.js";
import {
  compareGoldenFiles,
  expectedGoldenHashes,
  GOLDEN_BASE_NAME,
  GOLDEN_SAVE_STATE,
  goldenFixturesDir,
  isSaveState,
  type SelfTestResult,
} from "./selftest.js";
import type {
  MyFilterSummary,
  MyFiltersDeleteResult,
  MyFiltersDuplicateInput,
  MyFiltersDuplicateResult,
  MyFiltersLoadResult,
  MyFiltersRenameResult,
  MyFiltersSaveInput,
  MyFiltersSetPublicInput,
  MyFiltersSetPublicResult,
  MyFiltersSharingResult,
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
import {OperationJournal, isTerminalPhase, type OperationRecord} from "../state/operationJournal.js";
import {EntryCatalog, entrySummarySchema} from "./entryCatalog.js";
import {TierCatalog} from "./tierCatalog.js";
import {parseCsv, toCsv} from "./csv.js";
import type {
  AppearanceOptions,
  BtmDetails,
  BtmEditInput,
  BtmEditOp,
  BtmEditResult,
  BtmLayerEditChange,
  BtmLayerEditInput,
  BtmLayerEditResult,
  BtmListResult,
  BulkEditCustomRulesInput,
  BulkEditRulesInput,
  BulkRuleTarget,
  ChangeDiff,
  CustomRuleChange,
  CustomRuleDetails,
  CustomRuleEditInput,
  CustomRuleEditResult,
  CustomRuleOp,
  CreateFilterInput,
  CreateFilterResult,
  CustomRulesResult,
  EditResult,
  EditRulesInput,
  EditStyle,
  EntryDetails,
  EntryKind,
  FilterBasesResult,
  ListEntriesFilter,
  ListEntriesResult,
  ListRulesFilter,
  LintResult,
  ResolveEntryResult,
  RuleDetails,
  RuleSummary,
  SectionSummary,
  SectionsResult,
  SetThemeInput,
  SetThemeResult,
  SimulateInput,
  SimulateResult,
  SimulatedItem,
  Status,
  ThemeListResult,
  TierListDetails,
  TierListEditInput,
  TierListEditOp,
  TierListEditResult,
  TierListListResult,
  TierStructureChange,
  TierStructureEditInput,
  TierStructureEditResult,
} from "./types.js";
import {TieringEditor, TieringError} from "./tiering.js";

const ruleStyleSchema = z.object({
  textColor: z.string().nullable(),
  borderColor: z.string().nullable(),
  backgroundColor: z.string().nullable(),
  fontSize: z.number().nullable(),
});

const ruleSummarySchema = z.object({
  id: z.string(),
  itemTag: z.string(),
  entryId: z.number(),
  name: z.string(),
  type: z.string(),
  tier: z.string(),
  showHide: z.enum(["Show", "Hide", "Disable"]),
  activeAtCurrentStrictness: z.boolean(),
  inactiveReason: z.string().nullable(),
  hasDelta: z.boolean(),
  style: ruleStyleSchema,
});

const ruleDetailsSchema = ruleSummarySchema.extend({
  conditions: z.array(z.object({ident: z.string(), operator: z.string(), value: z.unknown()})),
  raw: z.string(),
});

const listRulesSchema = z.object({
  rules: z.array(ruleSummarySchema),
  nextCursor: z.string().nullable(),
});

const bridgeStatusSchema = z.object({
  loggedIn: z.boolean(),
  userName: z.string().nullable(),
  filterName: z.string(),
  strictness: z.string(),
  style: z.string(),
  changeCount: z.number(),
  saveLoaded: z.boolean(),
  customizerLoaded: z.boolean(),
  customRuleCount: z.number(),
  sectionCount: z.number(),
  revision: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  appVersion: z.string().nullable(),
  filterVersion: z.string().nullable(),
  optionFileVersion: z.string().nullable(),
});

const revisionSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const lintIssueSchema = z.object({
  severity: z.enum(["error", "warning", "info"]),
  code: z.enum([
    "NO_RULES",
    "UNREACHABLE_RULE",
    "SHADOWED_RULE",
    "DUPLICATE_RULE",
    "DUPLICATE_CONDITION",
    "DUPLICATE_ACTION",
    "DUPLICATE_BASE_TYPE",
    "CONDITION_LIMIT",
    "CONDITION_LINE_LIMIT",
    "LOW_CONTRAST",
    "DUPLICATE_STYLE",
    "TIER_LIST_DUPLICATE_BASE",
    "BTM_MULTI_TIER",
    "INVALID_STYLE_COMBO",
    "MISSING_CUSTOM_SOUND",
    "EMPTY_BASE_TYPE_LIST",
    "LINE_TOO_LONG",
  ]),
  message: z.string(),
  entryId: z.union([z.string(), z.number()]),
  ruleName: z.string(),
  order: z.number().int(),
  ruleId: z.string().optional(),
  property: z.string().optional(),
  line: z.number().int().nonnegative().optional(),
  length: z.number().int().nonnegative().optional(),
  firstEntryId: z.union([z.string(), z.number()]).optional(),
  contrast: z.number().optional(),
  textColor: z.string().optional(),
  backgroundColor: z.string().optional(),
  count: z.number().int().nonnegative().optional(),
  entryIds: z.array(z.union([z.string(), z.number()])).optional(),
  baseType: z.string().optional(),
  tierListIds: z.array(z.string()).optional(),
  btmNames: z.array(z.string()).optional(),
  conditions: z.array(z.object({
    ident: z.string(),
    kind: z.string(),
    operator: z.unknown().optional(),
    value: z.unknown().optional(),
  })).optional(),
});

const lintResultSchema = z.object({
  revision: revisionSchema,
  ok: z.boolean(),
  ruleCount: z.number().int().nonnegative(),
  issues: z.array(lintIssueSchema),
  summary: z.object({
    error: z.number().int().nonnegative(),
    warning: z.number().int().nonnegative(),
    info: z.number().int().nonnegative(),
  }),
  truncated: z.boolean(),
});

const customRuleConditionKindSchema = z.enum(["condition", "action", "style", "metadata", "unknown"]);

const customRuleConditionSchema = z.object({
  ident: z.string(),
  lineIndex: z.number().int().nonnegative(),
  identIndex: z.number().int().positive(),
  kind: customRuleConditionKindSchema,
  operator: z.unknown(),
  value: z.unknown(),
});

const customRuleSummarySchema = entrySummarySchema.extend({
  frozen: z.boolean(),
  builderName: z.string().nullable(),
  tierListGroup: z.union([z.number(), z.string()]).nullable(),
  targetWaypoint: z.string().nullable(),
  targetSection: z.string().nullable(),
  conditionCount: z.number().int().nonnegative(),
});

const customRulesResultSchema = z.object({
  revision: revisionSchema,
  rules: z.array(customRuleSummarySchema),
});

const customRuleDetailsSchema = customRuleSummarySchema.extend({
  revision: revisionSchema,
  conditions: z.array(customRuleConditionSchema),
  actions: z.array(customRuleConditionSchema),
  raw: z.string(),
});

const sectionSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  shortName: z.string(),
  internalOrder: z.number().nullable(),
  entryId: z.string().nullable(),
  tags: z.array(z.string()).nullable(),
  capabilities: z.array(z.literal("read")),
});

const sectionsResultSchema = z.object({
  revision: revisionSchema,
  sections: z.array(sectionSummarySchema),
  orphans: z.array(sectionSummarySchema),
});

const myFilterSummarySchema = z.object({
  saveStateName: z.string(),
  displayName: z.string(),
  iterationCount: z.number(),
  dateModified: z.number(),
  isPublic: z.boolean(),
  gameType: z.string(),
  baseFilter: z.string(),
  tags: z.array(z.number()),
});

const myFiltersListSchema = z.object({filters: z.array(myFilterSummarySchema)});

const myFiltersSaveSchema = z.object({
  saveStateName: z.string(),
  iterationCount: z.number(),
  revision: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});

const myFiltersRenameSchema = z.object({
  saveStateName: z.string(),
  displayName: z.string(),
  iterationCount: z.number(),
});

const myFiltersDuplicateSchema = myFiltersSaveSchema.extend({
  displayName: z.string(),
});

const myFiltersSharingSchema = z.object({
  saveStateName: z.string(),
  displayName: z.string(),
  isPublic: z.boolean(),
  gameType: z.string(),
  shareLink: z.string(),
  iterationCount: z.number(),
});

const myFiltersSetPublicSchema = z.object({
  saveStateName: z.string(),
  displayName: z.string(),
  isPublic: z.boolean(),
  iterationCount: z.number(),
});

const changeDiffSchema = z.object({
  ruleId: z.string(),
  property: z.string(),
  identifier: z.string().optional(),
  from: z.unknown(),
  to: z.unknown(),
});

const themeSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  current: z.boolean(),
});

const themeListSchema = z.object({
  revision: revisionSchema,
  baseFilter: z.string(),
  baseFilterDisplayName: z.string(),
  currentTheme: z.string(),
  themes: z.array(themeSummarySchema),
  themeEditCount: z.number().int().nonnegative(),
});

const setThemeDataSchema = z.object({
  beforeRevision: z.string(),
  revision: revisionSchema,
  previousTheme: z.string(),
  theme: z.string(),
  changes: z.array(changeDiffSchema),
  dryRun: z.boolean(),
  saveState: z.unknown(),
});

const simulateResultSchema = z.object({
  revision: revisionSchema,
  seed: z.number().nullable(),
  areaLevel: z.number().int(),
  expensiveMode: z.boolean(),
  sections: z.array(z.string()),
  bonusModifiers: z.array(z.string()),
  counts: z.object({
    rolls: z.number().int().nonnegative(),
    nullRolls: z.number().int().nonnegative(),
    visible: z.number().int().nonnegative(),
    hidden: z.number().int().nonnegative(),
    hideLayer: z.number().int().nonnegative(),
    catchAll: z.number().int().nonnegative(),
  }),
  warnings: z.array(z.string()),
  total: z.number().int().nonnegative(),
  items: z.array(z.unknown()),
});

const filterBaseSummarySchema = z.object({
  name: z.string(),
  displayName: z.string(),
  type: z.string(),
  current: z.boolean(),
  strictnessLevels: z.array(z.string()),
  themes: z.array(z.string()),
});

const filterBasesSchema = z.object({
  revision: revisionSchema,
  baseFilter: z.string(),
  strictness: z.string(),
  theme: z.string(),
  bases: z.array(filterBaseSummarySchema),
});

const createFilterDataSchema = z.object({
  beforeRevision: z.string(),
  revision: revisionSchema,
  dryRun: z.boolean(),
  baseFilter: z.string(),
  baseFilterDisplayName: z.string(),
  strictness: z.string(),
  theme: z.string(),
  changeCount: z.number().int().nonnegative(),
  previous: z.object({
    baseFilter: z.string(),
    strictness: z.string(),
    theme: z.string(),
    revision: z.string(),
  }),
  saveState: z.unknown(),
});

const variantSourceSchema = z.object({
  files: z.array(z.object({index: z.number().int(), strictness: z.string(), text: z.string()})),
  saveState: z.unknown(),
  branchName: z.string().optional(),
  versions: z.object({
    app: z.string().nullable(),
    filter: z.string().nullable(),
    optionFile: z.string().nullable(),
  }),
});

type BridgeStatus = z.infer<typeof bridgeStatusSchema>;

type BridgeError = {error: {code: string; message?: string; details?: unknown}};

class KnownNotAppliedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KnownNotAppliedError";
  }
}

type PageOperationHooks<T> = {
  opId: string;
  markSent: () => Promise<void>;
  checkpoint: (result: T, postRevision: string) => Promise<void>;
};

type PageOperationInput = {
  tool: string;
  requestHash: string;
  expectedRevision: string | null;
  idempotencyKey?: string;
  revisionObservable?: boolean;
  dryRun?: boolean;
};

type PageOperationSpec<T> = {
  input: PageOperationInput;
  run: (hooks: PageOperationHooks<T>) => Promise<T>;
};

export type StartedOperation = {
  operationId: string;
  tool: string;
  reused: boolean;
};

export type OperationView = OperationRecord & {running: boolean};

type LoadStateResult = {revision: string; changeCount: number; warnings: string[]};
type RevertResult = LoadStateResult & {diff: ChangeDiff[]};

function isBridgeError(value: unknown): value is BridgeError {
  return value != null && typeof value === "object" && "error" in value;
}

function errorMessage(error: BridgeError["error"]): string {
  const details = error.details == null ? "" : ` ${JSON.stringify(error.details)}`;
  return `${error.code}: ${error.message ?? "bridge error"}${details}`;
}

function isKnownNotApplied(error: BridgeError["error"]): boolean {
  if ([
    "STATE_CHANGED",
    "NO_CHANGES",
    "THEME_NOT_FOUND",
    "THEME_EDITS_PRESENT",
    "THEME_POSTCONDITION_FAILED",
    "THEME_APPLY_FAILED",
    "FILTER_CREATE_FAILED",
    "FILTER_CREATE_POSTCONDITION_FAILED",
    "IMPORT_FAILED",
    "IMPORT_TEXT_REQUIRED",
    "IMPORT_TEXT_INVALID",
    "BASE_FILTER_NOT_FOUND",
    "STRICTNESS_NOT_FOUND",
    "FILTER_BRANCH_UNAVAILABLE",
    "FILTER_SWAP_IN_PROGRESS",
    "CONFIRM_REQUIRED",
    "BASE_TYPE_NOT_IN_BTM",
    "BASE_TYPE_ALREADY_ASSIGNED",
    "BASE_TYPE_NOT_ASSIGNED",
    "BTM_CATCHALL_UNAVAILABLE",
    "BTM_TIER_NOT_REPRESENTABLE",
    "BTM_LAYER_NOOP",
    "BTM_LAYER_OP_UNSUPPORTED",
    "BTM_UI_UNAVAILABLE",
    "TIER_FIXED_NOT_STRUCTURAL",
    "TIER_REORDER_INVALID",
    "TIER_REORDER_NOT_A_TIER_LIST",
    "RULE_NOT_FOUND",
    "RULE_INACTIVE",
    "RULE_NOT_EDITABLE",
    "RULE_MISMATCH",
    "ENTRY_NOT_FOUND",
    "EDIT_TARGET_REQUIRED",
    "EDIT_EMPTY",
    "STYLE_COMBO_CONFLICT",
    "STYLE_COMBO_ACTIVE",
    "STYLE_COMBO_NOT_FOUND",
    "DUPLICATE_TARGET",
    "APPEARANCE_VALUE_INVALID",
    "APPEARANCE_OPTIONS_UNAVAILABLE",
    "FILTERBLADE_NOT_LOADED",
    "CUSTOMIZER_NOT_LOADED",
    "CUSTOM_RULE_NOT_FOUND",
    "CUSTOM_RULE_NOT_EDITABLE",
    "CUSTOM_RULE_INACTIVE",
    "TEMPLATE_REQUIRED",
    "TEMPLATE_NOT_FOUND",
    "CUSTOM_RULE_EXISTS",
    "CUSTOM_RULE_ID_INVALID",
    "ADD_BATCH_UNSUPPORTED",
    "CLONE_BATCH_UNSUPPORTED",
    "CONDITION_EDIT_UNSUPPORTED",
    "CONDITION_IDENT_UNKNOWN",
    "CONDITION_NOT_EDITABLE",
    "CONDITION_INDEX_REQUIRED",
    "CONDITION_INDEX_INVALID",
    "CONDITION_NOT_FOUND",
    "CONDITION_VALUE_INVALID",
    "CONDITION_OPERATOR_INVALID",
    "CONDITION_BATCH_CONFLICT",
    "WAYPOINT_NOT_FOUND",
    "PRIORITY_INVALID",
    "NAME_INVALID",
    "NAME_REQUIRED",
    "REMOVE_BATCH_UNSUPPORTED",
    "STATE_INVALID",
    "OPS_REQUIRED",
    "OPS_INVALID",
    "BASE_TYPE_NOT_FOUND",
    "TIER_OUT_OF_RANGE",
    "BTM_MODE_INVALID",
    "BTM_NOT_FOUND",
    "BTM_DEFINITIONS_UNAVAILABLE",
    "BTM_TIER_ENTRY_MISSING",
    "BTM_DATA_UNAVAILABLE",
    "NO_CHANGES",
  ].includes(error.code)) {
    return true;
  }
  if (error.code === "EDIT_FAILED" || error.code === "POSTCONDITION_FAILED") {
    const details = error.details;
    return details != null && typeof details === "object" && (details as {rolledBack?: unknown}).rolledBack === true;
  }
  return false;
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

function contentRevision(state: unknown): string | null {
  if (!isSaveState(state)) return null;
  try {
    return revisionOf(JSON.parse((state as {saveStateContent: string}).saveStateContent));
  } catch {
    return null;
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
  tabCheck?: () => Promise<number>;
};

export class FilterBladeSession {
  private lastMutationBaseRevision: string | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private replayingHistory = false;
  private historyLoaded = false;
  private readonly entries: EntryCatalog;
  private readonly tiers: TierCatalog;
  private readonly tiering: TieringEditor;
  private readonly operations: OperationJournal;

  constructor(
    private readonly bridge: Bridge,
    private readonly store: StateStore,
    private readonly options: SessionOptions = {},
  ) {
    this.entries = new EntryCatalog(bridge);
    this.tiers = new TierCatalog(bridge);
    this.tiering = new TieringEditor(bridge);
    this.operations = new OperationJournal(store.root);
  }

  private async requireWritable(skipFingerprint = false, allowOpenOperation = false): Promise<void> {
    if (!allowOpenOperation) {
      const open = await this.operations.listOpen();
      if (open.length > 0) throw new Error(`RECOVERY_REQUIRED: ${open[0]!.opId}`);
    }
    if (!skipFingerprint && this.options.fingerprintGate) {
      await this.options.fingerprintGate.ensureWritable();
    }
    if (this.options.tabCheck) {
      const count = await this.options.tabCheck();
      if (count > 1) throw new Error(`MULTIPLE_APP_TABS: found ${count} FilterBlade tabs`);
      if (count === 0) throw new Error("FILTERBLADE_NOT_LOADED: no FilterBlade tab with the expected origin");
    }
  }

  async status(): Promise<Status> {
    const raw = bridgeStatusSchema.parse(unwrap<BridgeStatus>(await this.bridge.call<BridgeStatus>("status")));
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
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await this.listRules({
          hasDelta: true,
          limit: 100,
          ...(cursor == null ? {} : {cursor}),
        });
        atRiskRules.push(
          ...page.rules.filter((rule) => !rule.activeAtCurrentStrictness).map((rule) => rule.id),
        );
        cursor = page.nextCursor;
        pages++;
      } while (cursor != null && pages < 10 && atRiskRules.length < 1000);
    } catch {
      atRiskRules = [];
    }

    let multipleTabs = this.options.multipleTabs ?? false;
    if (this.options.tabCheck) {
      try {
        multipleTabs = (await this.options.tabCheck()) > 1;
      } catch {
        multipleTabs = false;
      }
    }

    let pendingOperation: Status["pendingOperation"] = null;
    let operationError: string | null = null;
    try {
      const open = await this.operations.listOpen();
      if (open[0]) {
        pendingOperation = {
          opId: open[0].opId,
          tool: open[0].tool,
          phase: open[0].phase,
          startedAt: open[0].startedAt,
          preRevision: open[0].preRevision,
          preSnapshotId: open[0].preSnapshotId,
          postRevision: open[0].postRevision,
          currentRevision: raw.revision,
          inProgress: this.activeOperations.has(open[0].opId),
        };
      }
    } catch (error) {
      operationError = error instanceof Error ? error.message : String(error);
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
      saveLoaded: raw.saveLoaded ?? false,
      customizerLoaded: raw.customizerLoaded ?? false,
      customRuleCount: raw.customRuleCount ?? 0,
      sectionCount: raw.sectionCount ?? 0,
      revision: raw.revision,
      savedRevision,
      unsavedChanges: savedRevision != null && savedRevision !== raw.revision,
      appVersion: raw.appVersion ?? "unknown",
      filterVersion: raw.filterVersion ?? "unknown",
      optionFileVersion: raw.optionFileVersion ?? "unknown",
      fingerprint: fingerprint.value,
      verified,
      multipleTabs,
      locatorStrategy: "exact",
      atRiskRules,
      pendingOperation,
      recoveryRequired: (pendingOperation != null && !pendingOperation.inProgress) || operationError != null,
      operationError,
    };
  }

  async reconcileOperations(): Promise<{
    reconciled: OperationRecord[];
    open: OperationRecord[];
    recoveredDryRuns: string[];
    recoveredSelfTests: string[];
  }> {
    const busy = await this.bridge
      .call<{busy?: boolean}>("operationState")
      .then((value) => !!(value && value.busy))
      .catch(() => false);
    if (busy) {
      return {
        reconciled: [],
        open: await this.operations.listOpen(),
        recoveredDryRuns: [],
        recoveredSelfTests: [],
      };
    }
    let state = await this.getState();
    const recoveredDryRuns: string[] = [];
    const recoveredSelfTests: string[] = [];
    const pendingSelfTest = await this.store.readPendingSelfTest();
    if (pendingSelfTest) {
      // A self-test replaces the user's filter with the golden fixture. The
      // marker means the test did not clear it, so the previous state must be
      // put back before any new work is accepted.
      const snapshot = await this.store.readSnapshot(pendingSelfTest.snapshotId);
      const currentRevision = revisionOf(state);
      if (currentRevision !== revisionOf(snapshot)) {
        const raw = await this.bridge.call<
          {revision: string; changeCount: number; saveState: unknown} | {error: {code: string; message?: string}}
        >("loadState", [JSON.stringify(snapshot), currentRevision, null], 120_000);
        if (isBridgeError(raw)) {
          throw new Error(`SELF_TEST_RESTORE_FAILED: ${errorMessage(raw.error)}`);
        }
        const loaded = raw as {revision: string; changeCount: number; saveState: unknown};
        if (!isSaveState(loaded.saveState)) {
          throw new Error("SELF_TEST_RESTORE_FAILED: STATE_INVALID");
        }
        state = loaded.saveState;
      }
      await this.store.clearPendingSelfTest();
      recoveredSelfTests.push(pendingSelfTest.snapshotId);
    }
    for (const record of await this.operations.listOpen()) {
      if (!record.dryRun || !record.preSnapshotId) continue;
      // A dry run is expected to leave the page unchanged. If the process died
      // between applying the probe edit and restoring the pre state, put the
      // persisted pre snapshot back before any new work is accepted.
      if (revisionOf(state) === record.preRevision) continue;
      const snapshot = await this.store.readSnapshot(record.preSnapshotId);
      const raw = await this.bridge.call<
        {revision: string; changeCount: number; saveState: unknown} | {error: {code: string; message?: string}}
      >("loadState", [JSON.stringify(snapshot), revisionOf(state), null], 120_000);
      if (isBridgeError(raw)) {
        await this.operations.noteError(record.opId, errorMessage(raw.error)).catch(() => undefined);
        throw new Error(`DRY_RUN_RESTORE_FAILED: ${errorMessage(raw.error)}`);
      }
      const loaded = raw as {revision: string; changeCount: number; saveState: unknown};
      if (!isSaveState(loaded.saveState)) {
        await this.operations.noteError(record.opId, "STATE_INVALID: dry-run restore returned no saveState").catch(() => undefined);
        throw new Error("DRY_RUN_RESTORE_FAILED: STATE_INVALID");
      }
      state = loaded.saveState;
      recoveredDryRuns.push(record.opId);
    }
    const reconciled = await this.operations.reconcile(revisionOf(state), this.activeOperations);
    return {reconciled, open: await this.operations.listOpen(), recoveredDryRuns, recoveredSelfTests};
  }

  async listOperations(limit = 20): Promise<OperationRecord[]> {
    return this.operations.listRecent(limit);
  }

  async getOperation(opId: string): Promise<OperationView> {
    const record = await this.operations.get(opId);
    if (!record) throw new Error(`OPERATION_NOT_FOUND: ${opId}`);
    return {
      ...record,
      running: !isTerminalPhase(record.phase) && this.activeOperations.has(opId),
    };
  }

  async waitOperation(opId: string, timeoutMs = 25_000, pollMs = 250): Promise<OperationView> {
    const timeout = Number.isFinite(timeoutMs) ? Math.max(0, Math.min(timeoutMs, 55_000)) : 25_000;
    const interval = Number.isFinite(pollMs) ? Math.max(50, Math.min(pollMs, 5_000)) : 250;
    const deadline = Date.now() + timeout;
    let record = await this.getOperation(opId);
    while (!isTerminalPhase(record.phase) && record.running && Date.now() < deadline) {
      const remaining = Math.max(0, deadline - Date.now());
      await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining)));
      record = await this.getOperation(opId);
    }
    return record;
  }

  async recoverOperation(
    opId: string,
    resolution: "rolled_back" | "committed",
    confirm: string,
  ): Promise<OperationRecord> {
    if (confirm !== "RECOVER") throw new Error("CONFIRM_REQUIRED: expected RECOVER");
    if (this.activeOperations.has(opId)) {
      throw new Error(`OPERATION_IN_PROGRESS: ${opId}`);
    }
    const page = await this.bridge
      .call<{busy?: boolean; opId?: string | null}>("operationState")
      .catch(() => null);
    if (page && page.busy) {
      throw new Error(`OPERATION_IN_PROGRESS: ${page.opId ?? opId}`);
    }
    let currentRevision: string | undefined;
    try {
      currentRevision = revisionOf(await this.getState());
    } catch {
      currentRevision = undefined;
    }
    return this.operations.recover(opId, resolution, currentRevision);
  }

  async navigate(screen: string): Promise<{screen: string; previousScreen: string; status: Status}> {
    const raw = await this.bridge.call<
      {screen: string; previousScreen: string} | BridgeError
    >("navigate", [screen], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {
      screen: raw.screen,
      previousScreen: raw.previousScreen,
      status: await this.status(),
    };
  }

  async open(options: {screen?: string; rule?: string} = {}): Promise<Status> {
    const release = this.acquireMutation("fb_open");
    try {
      await this.bridge.focus().catch(() => undefined);
      await this.bridge.inject();
      if (options.rule) await this.openRule(options.rule);
      return await this.status();
    } finally {
      release();
    }
  }

  async openRule(id: string): Promise<void> {
    const result = await this.bridge.call("openRule", [id]);
    unwrap(result);
  }

  async listRules(filter: ListRulesFilter = {}): Promise<{rules: RuleSummary[]; nextCursor: string | null}> {
    const result = await this.bridge.call<{rules: RuleSummary[]; nextCursor: string | null}>("listRules", [filter]);
    return listRulesSchema.parse(unwrap(result));
  }

  async getRule(id: string): Promise<RuleDetails> {
    const result = await this.bridge.call<RuleDetails>("getRule", [id]);
    return ruleDetailsSchema.parse(unwrap(result)) as RuleDetails;
  }

  async listEntries(filter: ListEntriesFilter = {}): Promise<ListEntriesResult> {
    return this.entries.list(filter);
  }

  async getEntry(entryId: string | number): Promise<EntryDetails> {
    return this.entries.get(entryId);
  }

  async listCustomRules(query?: string): Promise<CustomRulesResult> {
    const result = await this.bridge.call<CustomRulesResult>("listCustomRules", [query ?? null]);
    return customRulesResultSchema.parse(unwrap(result));
  }

  async getCustomRule(entryId: string | number): Promise<CustomRuleDetails> {
    const result = await this.bridge.call<CustomRuleDetails>("getCustomRule", [String(entryId)]);
    return customRuleDetailsSchema.parse(unwrap(result)) as CustomRuleDetails;
  }

  async listSections(): Promise<SectionsResult> {
    const result = await this.bridge.call<SectionsResult>("listSections");
    return sectionsResultSchema.parse(unwrap(result));
  }

  async resolveEntry(name: string, kind?: EntryKind): Promise<ResolveEntryResult> {
    return this.entries.resolve(name, kind);
  }

  async appearanceOptions(): Promise<AppearanceOptions> {
    return this.entries.options();
  }

  async listTierLists(): Promise<TierListListResult> {
    return this.tiers.listTierLists();
  }

  async getTierList(tierListId: string | number): Promise<TierListDetails> {
    return this.tiers.getTierList(tierListId);
  }

  async listBtm(): Promise<BtmListResult> {
    return this.tiers.listBtm();
  }

  async getBtm(btmName: string, includeAssignments = false): Promise<BtmDetails> {
    return this.tiers.getBtm(btmName, includeAssignments);
  }

  private csvTargetPath(inputPath: string | undefined, prefix: string): string {
    const target = inputPath
      ? assertInsideProject(this.store.root, inputPath)
      : path.join(this.store.root, "filters", `${prefix}-${Date.now()}.csv`);
    if (path.extname(target).toLowerCase() !== ".csv") {
      throw new Error("CSV_TARGET_INVALID: expected .csv");
    }
    return target;
  }

  async exportTierListCsv(input: {tierListId: string | number; path?: string}): Promise<{
    path: string;
    tierListId: string;
    entryCount: number;
    bytes: number;
    revision: string;
  }> {
    const details = await this.getTierList(input.tierListId);
    const assignments = new Map<string, {tier: string; locked: boolean; entryId: string; name: string}>();
    for (const entry of details.entries) {
      for (const baseType of entry.baseTypes) {
        assignments.set(baseType, {
          tier: entry.tier,
          locked: entry.lockedBaseTypes.includes(baseType),
          entryId: entry.entryId,
          name: entry.name,
        });
      }
    }
    const rows: string[][] = [["baseType", "tier", "locked", "entryId", "ruleName"]];
    for (const [baseType, value] of [...assignments].sort((left, right) => left[0].localeCompare(right[0]))) {
      rows.push([baseType, value.tier, String(value.locked), value.entryId, value.name]);
    }
    const target = this.csvTargetPath(input.path, `tier-list-${String(input.tierListId)}`);
    await writeFile(target, toCsv(rows), "utf8");
    const info = await stat(target);
    return {
      path: target,
      tierListId: String(input.tierListId),
      entryCount: assignments.size,
      bytes: info.size,
      revision: details.revision,
    };
  }

  async importTierListCsv(input: {
    tierListId: string | number;
    path: string;
    expectedRevision: string;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<TierListEditResult & {path: string; rows: number; ops: number}> {
    const source = assertInsideProject(this.store.root, input.path);
    const details = await this.getTierList(input.tierListId);
    const current = new Map<string, {tier: string; locked: boolean}>();
    for (const entry of details.entries) {
      for (const baseType of entry.baseTypes) {
        current.set(baseType, {tier: entry.tier, locked: entry.lockedBaseTypes.includes(baseType)});
      }
    }
    const rows = parseCsv(await readFile(source, "utf8"));
    if (rows.length === 0) throw new Error("CSV_EMPTY");
    const firstRow = rows[0];
    if (!firstRow) throw new Error("CSV_EMPTY");
    const header = firstRow.map((value) => value.trim().toLowerCase());
    const baseIndex = header.indexOf("basetype");
    const tierIndex = header.indexOf("tier");
    const lockedIndex = header.indexOf("locked");
    if (baseIndex < 0 || tierIndex < 0) {
      throw new Error("CSV_HEADER_INVALID: expected baseType,tier");
    }
    const addByTier = new Map<string, string[]>();
    const moveByTier = new Map<string, string[]>();
    const lockGroups = new Map<string, string[]>();
    for (let index = 1; index < rows.length; index++) {
      const row = rows[index];
      if (!row) continue;
      const baseType = String(row[baseIndex] ?? "").trim();
      const tier = String(row[tierIndex] ?? "").trim();
      if (baseType.length === 0 || tier.length === 0) {
        throw new Error(`CSV_ROW_INVALID: row ${index + 1}`);
      }
      const existing = current.get(baseType);
      if (existing == null) {
        if (!addByTier.has(tier)) addByTier.set(tier, []);
        addByTier.get(tier)?.push(baseType);
      } else if (existing.tier !== tier) {
        if (!moveByTier.has(tier)) moveByTier.set(tier, []);
        moveByTier.get(tier)?.push(baseType);
      }
      if (lockedIndex >= 0) {
        const lockedText = String(row[lockedIndex] ?? "").trim().toLowerCase();
        const locked = lockedText === "true" || lockedText === "1" || lockedText === "yes";
        if (existing != null && existing.locked !== locked) {
          const key = locked ? "true" : "false";
          if (!lockGroups.has(key)) lockGroups.set(key, []);
          lockGroups.get(key)?.push(baseType);
        }
      }
    }
    const ops: TierListEditOp[] = [];
    for (const [tier, items] of addByTier) ops.push({op: "add", items, targetTier: tier});
    for (const [tier, items] of moveByTier) ops.push({op: "move", items, targetTier: tier});
    for (const [locked, items] of lockGroups) ops.push({op: "lock", items, locked: locked === "true"});
    if (ops.length === 0) throw new Error("NO_CHANGES");
    const result = await this.editTierList({
      expectedRevision: input.expectedRevision,
      tierListId: input.tierListId,
      ops,
      ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    });
    return {...result, path: input.path, rows: rows.length - 1, ops: ops.length};
  }

  async exportBtmCsv(input: {btmName: string; path?: string}): Promise<{
    path: string;
    btmName: string;
    entryCount: number;
    bytes: number;
    revision: string;
  }> {
    const details = await this.getBtm(input.btmName, true);
    const changeByBase = new Map(details.changes.map((change) => [change.baseType, change]));
    const rows: string[][] = [["baseType", "tier", "mode", "locked"]];
    const assignments = details.assignments ?? [];
    if (assignments.length > 0) {
      for (const assignment of [...assignments].sort((left, right) => left.baseType.localeCompare(right.baseType))) {
        const change = changeByBase.get(assignment.baseType);
        rows.push([
          assignment.baseType,
          String(assignment.tier),
          String(change ? change.mode : 0),
          String(assignment.locked),
        ]);
      }
    } else {
      for (const tier of details.tiers) {
        for (const baseType of tier.baseTypes) {
          const change = changeByBase.get(baseType);
          rows.push([
            baseType,
            String(tier.tier),
            String(change ? change.mode : 0),
            String(details.lockedBaseTypes.includes(baseType)),
          ]);
        }
      }
    }
    const target = this.csvTargetPath(input.path, `btm-${input.btmName}`);
    await writeFile(target, toCsv(rows), "utf8");
    const info = await stat(target);
    return {
      path: target,
      btmName: input.btmName,
      entryCount: rows.length - 1,
      bytes: info.size,
      revision: details.revision,
    };
  }

  async importBtmCsv(input: {
    btmName: string;
    path: string;
    expectedRevision: string;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<BtmEditResult & {path: string; rows: number; ops: number}> {
    const source = assertInsideProject(this.store.root, input.path);
    const details = await this.getBtm(input.btmName, true);
    const current = new Map<string, {tier: number; mode: number}>();
    for (const assignment of details.assignments ?? []) {
      current.set(assignment.baseType, {tier: assignment.tier, mode: 0});
    }
    for (const change of details.changes) {
      const existing = current.get(change.baseType);
      if (existing) existing.mode = change.mode;
    }
    const rows = parseCsv(await readFile(source, "utf8"));
    if (rows.length === 0) throw new Error("CSV_EMPTY");
    const firstRow = rows[0];
    if (!firstRow) throw new Error("CSV_EMPTY");
    const header = firstRow.map((value) => value.trim().toLowerCase());
    const baseIndex = header.indexOf("basetype");
    const tierIndex = header.indexOf("tier");
    const modeIndex = header.indexOf("mode");
    if (baseIndex < 0 || tierIndex < 0) {
      throw new Error("CSV_HEADER_INVALID: expected baseType,tier");
    }
    const ops: BtmEditOp[] = [];
    for (let index = 1; index < rows.length; index++) {
      const row = rows[index];
      if (!row) continue;
      const baseType = String(row[baseIndex] ?? "").trim();
      const tierNumber = Number(String(row[tierIndex] ?? "").trim());
      if (baseType.length === 0 || !Number.isInteger(tierNumber)) {
        throw new Error(`CSV_ROW_INVALID: row ${index + 1}`);
      }
      const modeNumber = modeIndex >= 0 ? Number(String(row[modeIndex] ?? "0").trim()) : 0;
      const mode = modeNumber === 2 ? 2 : 0;
      const existing = current.get(baseType);
      if (existing == null) {
        ops.push({op: "add", baseType, tier: tierNumber, mode});
      } else if (existing.tier !== tierNumber || existing.mode !== mode) {
        ops.push({op: "set", baseType, tier: tierNumber, mode});
      }
    }
    if (ops.length === 0) throw new Error("NO_CHANGES");
    const result = await this.editBtm({
      expectedRevision: input.expectedRevision,
      btmName: input.btmName,
      ops,
      ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    });
    return {...result, path: input.path, rows: rows.length - 1, ops: ops.length};
  }

  async getState(): Promise<unknown> {
    const result = await this.bridge.call<unknown>("getState");
    return unwrap(result);
  }

  private async assertPageIdle(): Promise<void> {
    const pageOperation = await this.bridge.call<{busy?: boolean; opId?: string | null}>("operationState");
    if (pageOperation && pageOperation.busy) {
      throw new Error(`OPERATION_IN_PROGRESS: ${pageOperation.opId ?? "unknown"}`);
    }
  }

  private mutationInFlight: string | null = null;
  private readonly activeOperations = new Set<string>();

  private acquireMutation(tool: string): () => void {
    if (this.mutationInFlight) {
      throw new Error(`OPERATION_IN_PROGRESS: ${this.mutationInFlight}`);
    }
    this.mutationInFlight = tool;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.mutationInFlight = null;
    };
  }

  isMutationActive(): boolean {
    return this.mutationInFlight != null;
  }

  private async rememberMutationBase(revision: string): Promise<void> {
    this.lastMutationBaseRevision = revision;
    // Persist the base so fb_diff still works after a server restart.
    await this.store.writeDiffBase(revision).catch(() => undefined);
    if (this.replayingHistory) return;
    await this.loadHistory();
    if (this.undoStack[this.undoStack.length - 1] !== revision) {
      this.undoStack.push(revision);
      if (this.undoStack.length > 100) this.undoStack.splice(0, this.undoStack.length - 100);
    }
    this.redoStack = [];
    await this.saveHistory();
  }

  private historyPath(): string {
    return path.join(this.store.root, "state", "undo-state.json");
  }

  private async loadHistory(): Promise<void> {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    try {
      const raw = JSON.parse(await readFile(this.historyPath(), "utf8")) as {
        undo?: unknown;
        redo?: unknown;
      };
      if (Array.isArray(raw.undo)) this.undoStack = raw.undo.filter((item): item is string => typeof item === "string").slice(-100);
      if (Array.isArray(raw.redo)) this.redoStack = raw.redo.filter((item): item is string => typeof item === "string").slice(-100);
    } catch (error) {
      // Missing or corrupt history is not fatal.
    }
  }

  private async saveHistory(): Promise<void> {
    try {
      const target = this.historyPath();
      await mkdir(path.dirname(target), {recursive: true});
      await writeFile(target, JSON.stringify({undo: this.undoStack.slice(-100), redo: this.redoStack.slice(-100)}, null, 2), "utf8");
    } catch (error) {
      // History is a convenience; never fail a mutation because it cannot be saved.
    }
  }

  private async snapshotForRevision(revision: string): Promise<SnapshotMeta | null> {
    const snapshots = await this.store.listSnapshots(200);
    return snapshots.find((snapshot) => snapshot.revision === revision) ?? null;
  }

  async undo(expectedRevision: string): Promise<RevertResult> {
    if (!expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    await this.loadHistory();
    while (this.undoStack.length > 0) {
      const revision = this.undoStack.pop() as string;
      const snapshot = await this.snapshotForRevision(revision);
      if (!snapshot) continue;
      const currentRevision = revisionOf(await this.getState());
      try {
        this.replayingHistory = true;
        const result = await this.revert(snapshot.id, expectedRevision);
        this.redoStack.push(currentRevision);
        if (this.redoStack.length > 100) this.redoStack.splice(0, this.redoStack.length - 100);
        await this.saveHistory();
        return result;
      } catch (error) {
        this.undoStack.push(revision);
        await this.saveHistory();
        throw error;
      } finally {
        this.replayingHistory = false;
      }
    }
    throw new Error("NOTHING_TO_UNDO");
  }

  async redo(expectedRevision: string): Promise<RevertResult> {
    if (!expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    await this.loadHistory();
    while (this.redoStack.length > 0) {
      const revision = this.redoStack.pop() as string;
      const snapshot = await this.snapshotForRevision(revision);
      if (!snapshot) continue;
      const currentRevision = revisionOf(await this.getState());
      try {
        this.replayingHistory = true;
        const result = await this.revert(snapshot.id, expectedRevision);
        this.undoStack.push(currentRevision);
        if (this.undoStack.length > 100) this.undoStack.splice(0, this.undoStack.length - 100);
        await this.saveHistory();
        return result;
      } catch (error) {
        this.redoStack.push(revision);
        await this.saveHistory();
        throw error;
      } finally {
        this.replayingHistory = false;
      }
    }
    throw new Error("NOTHING_TO_REDO");
  }

  private async runPageOperation<T>(
    input: PageOperationInput,
    run: (hooks: PageOperationHooks<T>) => Promise<T>,
    onStarted?: (opId: string, reused: boolean) => void,
  ): Promise<T> {
    const release = this.acquireMutation(input.tool);
    try {
      return await this.runPageOperationLocked(input, run, onStarted);
    } finally {
      release();
    }
  }

  private async startPageOperation<T>(spec: PageOperationSpec<T>): Promise<StartedOperation> {
    const {input, run} = spec;
    if (input.idempotencyKey) {
      const existing = await this.operations.findReusable(
        input.idempotencyKey,
        input.tool,
        input.requestHash,
      );
      if (existing && (existing.phase === "committed" || this.activeOperations.has(existing.opId))) {
        return {operationId: existing.opId, tool: input.tool, reused: true};
      }
    }

    let resolveStarted!: (opId: string) => void;
    let rejectStarted!: (error: unknown) => void;
    let startedOpId: string | null = null;
    let reused = false;
    const started = new Promise<string>((resolve) => {
      resolveStarted = resolve;
    });
    const failed = new Promise<never>((_, reject) => {
      rejectStarted = reject;
    });
    const onStarted = (opId: string, wasReused: boolean): void => {
      startedOpId = opId;
      reused = wasReused;
      if (!wasReused) this.activeOperations.add(opId);
      resolveStarted(opId);
    };
    const task = this.runPageOperation(input, run, onStarted);
    const cleanup = (): void => {
      if (startedOpId) this.activeOperations.delete(startedOpId);
    };
    void task.then(cleanup, (error) => {
      cleanup();
      rejectStarted(error);
    });
    try {
      const operationId = await Promise.race([started, failed]);
      return {operationId, tool: input.tool, reused};
    } catch (error) {
      if (input.idempotencyKey) {
        const message = error instanceof Error ? error.message : String(error);
        if (/^(OPERATION_IN_PROGRESS|RECOVERY_REQUIRED)/.test(message)) {
          const existing = await this.operations.findReusable(
            input.idempotencyKey,
            input.tool,
            input.requestHash,
          );
          if (existing && (existing.phase === "committed" || this.activeOperations.has(existing.opId))) {
            return {operationId: existing.opId, tool: input.tool, reused: true};
          }
        }
      }
      throw error;
    }
  }

  private async runPageOperationLocked<T>(
    input: PageOperationInput,
    run: (hooks: PageOperationHooks<T>) => Promise<T>,
    onStarted?: (opId: string, reused: boolean) => void,
  ): Promise<T> {
    await this.requireWritable(false, true);
    await this.assertPageIdle();
    const before = await this.getState();
    const preRevision = revisionOf(before);
    const started = await this.operations.begin({
      tool: input.tool,
      requestHash: input.requestHash,
      idempotencyKey: input.idempotencyKey ?? null,
      revisionObservable: input.revisionObservable ?? true,
      activeOpIds: this.activeOperations,
      expectedRevision: input.expectedRevision,
      preRevision,
      dryRun: input.dryRun ?? false,
    });
    if (started.cachedResult !== undefined) {
      onStarted?.(started.record.opId, true);
      return started.cachedResult as T;
    }
    const opId = started.record.opId;
    onStarted?.(opId, false);

    let pre;
    try {
      pre = await this.store.saveSnapshot(before, {
        label: `pre-${input.tool}`,
        tool: input.tool,
        parentRevision: input.expectedRevision,
      });
      await this.rememberMutationBase(pre.revision);
      await this.operations.attachSnapshot(opId, pre.id);
    } catch (error) {
      await this.operations.fail(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }

    let sent = false;
    let applied = false;
    let recordedRevision: string | null = null;
    const hooks: PageOperationHooks<T> = {
      opId,
      markSent: async () => {
        if (sent) return;
        await this.operations.markApplying(opId);
        sent = true;
      },
      checkpoint: async (result, postRevision) => {
        if (applied) return;
        await this.operations.checkpointApplied(opId, result, postRevision);
        applied = true;
        recordedRevision = postRevision;
      },
    };

    try {
      const result = await run(hooks);
      if (!applied) {
        const reported = result != null && typeof result === "object"
          ? (result as {revision?: unknown}).revision
          : null;
        const postRevision = typeof reported === "string"
          ? reported
          : input.revisionObservable === false
            ? preRevision
            : revisionOf(await this.getState());
        await hooks.checkpoint(result, postRevision);
      }
      if (recordedRevision == null) throw new Error("OPERATION_REVISION_MISSING");
      await this.operations.complete(opId, result, recordedRevision);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (applied) {
        await this.operations.noteError(opId, message).catch(() => undefined);
      } else if (error instanceof KnownNotAppliedError || !sent) {
        await this.operations.fail(opId, message).catch(() => undefined);
      } else {
        await this.operations.markUnknown(opId, message).catch(() => undefined);
      }
      throw error;
    }
  }

  async editRules(input: EditRulesInput): Promise<EditResult> {
    return this.editRulesInternal(input, false);
  }

  private bulkLimit(target: BulkRuleTarget): number {
    const value = target.limit ?? 100;
    if (!Number.isInteger(value) || value < 1) throw new Error("BULK_LIMIT_INVALID");
    if (value > 500) throw new Error("BULK_LIMIT_TOO_LARGE: max 500");
    return value;
  }

  private assertBulkTarget(target: BulkRuleTarget): void {
    const hasEntryIds = Array.isArray(target.entryIds) && target.entryIds.length > 0;
    const selectors = [target.tier, target.type, target.query, target.section].filter(
      (value) => value != null && String(value).length > 0,
    );
    if (hasEntryIds && selectors.length > 0) {
      throw new Error("CONFLICTING_BULK_SELECTOR: entryIds cannot be combined with tier/type/query/section");
    }
    if (!hasEntryIds && selectors.length === 0) {
      throw new Error("BULK_TARGET_REQUIRED: provide tier, type, query, section, or entryIds");
    }
    if (target.section != null && (target.tier != null || target.type != null)) {
      throw new Error("CONFLICTING_BULK_SELECTOR: section targets custom rules and cannot be combined with tier/type");
    }
  }

  private async resolveBulkCustomTargets(
    target: BulkRuleTarget,
  ): Promise<Array<{entryId: string | number; name: string}>> {
    const listed = await this.listCustomRules();
    const wanted = target.entryIds?.length
      ? new Set(target.entryIds.map((id) => String(id)))
      : null;
    let rules = listed.rules.filter((rule) => !rule.frozen);
    if (wanted) rules = rules.filter((rule) => wanted.has(String(rule.entryId)));
    if (target.section != null) {
      const section = target.section;
      rules = rules.filter(
        (rule) => rule.targetSection === section || rule.targetWaypoint === section,
      );
    }
    if (target.query != null) {
      const query = target.query.toLowerCase();
      rules = rules.filter((rule) =>
        `${rule.name} ${rule.entryId}`.toLowerCase().includes(query),
      );
    }
    if (!target.includeInactive) rules = rules.filter((rule) => rule.active);
    return rules.map((rule) => ({entryId: rule.entryId, name: rule.name}));
  }

  private async resolveBulkTargets(
    target: BulkRuleTarget,
    limit: number,
  ): Promise<Array<{entryId: string | number; name: string}>> {
    if (target.section != null) {
      const custom = await this.resolveBulkCustomTargets(target);
      const combined: Array<{entryId: string | number; name: string}> = [...custom];
      const seen = new Set(combined.map((item) => String(item.entryId)));
      let cursor: string | null = null;
      do {
        const page = await this.listRules({
          section: target.section,
          activeOnly: !target.includeInactive,
          limit: 100,
          ...(cursor == null ? {} : {cursor}),
        });
        for (const rule of page.rules) {
          const key = String(rule.entryId);
          if (seen.has(key)) continue;
          seen.add(key);
          combined.push({entryId: rule.entryId, name: rule.name});
          if (combined.length > limit) return combined;
        }
        cursor = page.nextCursor;
      } while (cursor != null);
      return combined;
    }
    if (target.entryIds?.length) {
      const out: Array<{entryId: string | number; name: string}> = [];
      for (const entryId of target.entryIds) {
        const entry = await this.getEntry(entryId);
        if (entry.kind !== "catalog" && entry.kind !== "custom") {
          throw new Error(`BULK_TARGET_NOT_EDITABLE: ${entryId} is ${entry.kind}`);
        }
        out.push({entryId: entry.entryId, name: entry.name});
        if (out.length > limit) return out;
      }
      return out;
    }
    const out: Array<{entryId: string | number; name: string}> = [];
    let cursor: string | null = null;
    do {
      const page = await this.listRules({
        ...(target.tier == null ? {} : {tier: target.tier}),
        ...(target.type == null ? {} : {type: target.type}),
        ...(target.query == null ? {} : {query: target.query}),
        activeOnly: !target.includeInactive,
        limit: 100,
        ...(cursor == null ? {} : {cursor}),
      });
      for (const rule of page.rules) {
        out.push({entryId: rule.entryId, name: rule.name});
        if (out.length > limit) return out;
      }
      cursor = page.nextCursor;
    } while (cursor != null);
    return out;
  }

  async bulkEditRules(
    input: BulkEditRulesInput,
  ): Promise<EditResult & {matched: number; targets: Array<{entryId: string | number; name: string}>}> {
    this.assertBulkTarget(input.target);
    if (input.style == null && input.visibility == null) {
      throw new Error("BULK_EDIT_REQUIRED: provide style or visibility");
    }
    const limit = this.bulkLimit(input.target);
    const targets = await this.resolveBulkTargets(input.target, limit);
    if (targets.length === 0) throw new Error("NO_MATCHING_RULES");
    if (targets.length > limit) throw new Error(`TOO_MANY_TARGETS: ${targets.length} > ${limit}`);
    const sorted = [...targets].sort((left, right) =>
      String(left.entryId).localeCompare(String(right.entryId)),
    );
    const style =
      input.style == null
        ? null
        : input.detachStyleCombos === true && input.style.styleCombo === undefined
          ? {...input.style, styleCombo: null}
          : input.style;
    const edits = sorted.map((target) => ({
      entryId: target.entryId,
      ...(style == null ? {} : {style}),
      ...(input.visibility == null ? {} : {visibility: input.visibility}),
    }));
    const result = await this.editRules({
      expectedRevision: input.expectedRevision,
      edits,
      allowInactive: input.target.includeInactive === true,
      ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    });
    return {...result, matched: targets.length, targets: sorted};
  }

  async bulkEditCustomRules(
    input: BulkEditCustomRulesInput,
  ): Promise<
    CustomRuleEditResult & {matched: number; targets: Array<{entryId: string | number; name: string}>}
  > {
    this.assertBulkTarget(input.target);
    const limit = this.bulkLimit(input.target);
    const targets = await this.resolveBulkCustomTargets(input.target);
    if (targets.length === 0) throw new Error("NO_MATCHING_CUSTOM_RULES");
    if (targets.length > limit) throw new Error(`TOO_MANY_TARGETS: ${targets.length} > ${limit}`);
    const sorted = [...targets].sort((left, right) =>
      String(left.entryId).localeCompare(String(right.entryId)),
    );
    const ops = sorted.map((target) => ({
      entryId: target.entryId,
      ...input.condition,
    })) as CustomRuleOp[];
    const result = await this.editCustomRule({
      expectedRevision: input.expectedRevision,
      ops,
      allowInactive: input.target.includeInactive === true,
      ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    });
    return {...result, matched: targets.length, targets: sorted};
  }

  async bulkRemoveCustomRules(input: {
    expectedRevision: string;
    target: Omit<BulkRuleTarget, "tier" | "type">;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<CustomRuleEditResult & {matched: number; targets: Array<{entryId: string | number; name: string}>}> {
    this.assertBulkTarget(input.target);
    const limit = this.bulkLimit(input.target);
    const targets = await this.resolveBulkCustomTargets(input.target);
    if (targets.length === 0) throw new Error("NO_MATCHING_CUSTOM_RULES");
    if (targets.length > limit) throw new Error(`TOO_MANY_TARGETS: ${targets.length} > ${limit}`);
    const sorted = [...targets].sort((left, right) =>
      String(right.entryId).localeCompare(String(left.entryId)),
    );
    const changes: CustomRuleChange[] = [];
    let result: CustomRuleEditResult | null = null;
    for (const [index, target] of sorted.entries()) {
      const revision = result == null ? input.expectedRevision : result.revision;
      result = await this.editCustomRule({
        expectedRevision: revision,
        ops: [{entryId: target.entryId, op: "remove"}],
        allowInactive: input.target.includeInactive === true,
        ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
        ...(input.idempotencyKey == null ? {} : {idempotencyKey: `${input.idempotencyKey}:${index}`}),
      });
      changes.push(...result.changes);
    }
    if (result == null) throw new Error("NO_MATCHING_CUSTOM_RULES");
    return {...result, changes, matched: targets.length, targets};
  }

  async bulkRenameCustomRules(input: {
    expectedRevision: string;
    target: Omit<BulkRuleTarget, "tier" | "type">;
    prefix?: string;
    suffix?: string;
    find?: string;
    replace?: string;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<CustomRuleEditResult & {matched: number; targets: Array<{entryId: string | number; name: string}>}> {
    this.assertBulkTarget(input.target);
    if (input.prefix == null && input.suffix == null && input.find == null) {
      throw new Error("RENAME_REQUIRED: provide prefix, suffix, or find");
    }
    const limit = this.bulkLimit(input.target);
    const targets = await this.resolveBulkCustomTargets(input.target);
    if (targets.length === 0) throw new Error("NO_MATCHING_CUSTOM_RULES");
    if (targets.length > limit) throw new Error(`TOO_MANY_TARGETS: ${targets.length} > ${limit}`);
    const ops = targets.map((target) => {
      let name = target.name;
      if (input.find != null) name = name.split(input.find).join(input.replace ?? "");
      name = `${input.prefix ?? ""}${name}${input.suffix ?? ""}`;
      return {entryId: target.entryId, op: "rename", name} as CustomRuleOp;
    });
    const result = await this.editCustomRule({
      expectedRevision: input.expectedRevision,
      ops,
      allowInactive: input.target.includeInactive === true,
      ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    });
    return {...result, matched: targets.length, targets};
  }

  async bulkCloneCustomRules(input: {
    expectedRevision: string;
    target: Omit<BulkRuleTarget, "tier" | "type">;
    count?: number;
    nameSuffix?: string;
    targetWaypoint?: string;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<CustomRuleEditResult & {matched: number; clones: number; createdEntryIds: string[]; targets: Array<{entryId: string | number; name: string}>}> {
    this.assertBulkTarget(input.target);
    const count = input.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error("CLONE_COUNT_INVALID: 1..50");
    const limit = this.bulkLimit(input.target);
    const targets = await this.resolveBulkCustomTargets(input.target);
    if (targets.length === 0) throw new Error("NO_MATCHING_CUSTOM_RULES");
    if (targets.length > limit) throw new Error(`TOO_MANY_TARGETS: ${targets.length} > ${limit}`);
    const suffix = input.nameSuffix ?? " copy";
    const changes: CustomRuleChange[] = [];
    const created: string[] = [];
    let result: CustomRuleEditResult | null = null;
    let batch = 0;
    for (const target of targets) {
      for (let index = 1; index <= count; index++) {
        const name = count === 1 ? `${target.name}${suffix}` : `${target.name}${suffix} ${index}`;
        const revision = result == null ? input.expectedRevision : result.revision;
        result = await this.editCustomRule({
          expectedRevision: revision,
          ops: [{
            entryId: target.entryId,
            op: "clone",
            name,
            ...(input.targetWaypoint == null ? {} : {targetWaypoint: input.targetWaypoint}),
          }],
          allowInactive: input.target.includeInactive === true,
          ...(input.dryRun == null ? {} : {dryRun: input.dryRun}),
          ...(input.idempotencyKey == null ? {} : {idempotencyKey: `${input.idempotencyKey}:${batch}`}),
        });
        batch++;
        changes.push(...result.changes);
        if (result.createdEntryId) created.push(result.createdEntryId);
      }
    }
    if (result == null) throw new Error("NO_MATCHING_CUSTOM_RULES");
    return {...result, changes, matched: targets.length, clones: batch, createdEntryIds: created, targets};
  }

  async strictnessSummary(): Promise<{
    revision: string;
    levels: Array<{strictness: string; bytes: number; lines: number}>;
  }> {
    const raw = await this.bridge.call<
      {files: Array<{strictness: string; text: string}>; saveState: unknown} | BridgeError
    >("exportVariants", [null], 180_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {
      revision: revisionOf(raw.saveState),
      levels: raw.files.map((file) => ({
        strictness: file.strictness,
        bytes: file.text.length,
        lines: file.text.split(/\r?\n/).length,
      })),
    };
  }

  async compareStrictness(left: string, right: string): Promise<{
    left: string;
    right: string;
    leftBytes: number;
    rightBytes: number;
    onlyInLeft: string[];
    onlyInRight: string[];
    truncated: boolean;
  }> {
    if (!left || !right) throw new Error("STRICTNESS_REQUIRED");
    const raw = await this.bridge.call<
      {files: Array<{strictness: string; text: string}>; saveState: unknown} | BridgeError
    >("exportVariants", [null], 180_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    const leftFile = raw.files.find((file) => file.strictness === left);
    const rightFile = raw.files.find((file) => file.strictness === right);
    if (!leftFile || !rightFile) throw new Error("STRICTNESS_NOT_FOUND");
    const normalize = (text: string) => text.split(/\r?\n/).map((line) => line.trimEnd());
    const leftLines = new Set(normalize(leftFile.text).filter((line) => line.length > 0));
    const rightLines = new Set(normalize(rightFile.text).filter((line) => line.length > 0));
    const onlyInLeft = [...leftLines].filter((line) => !rightLines.has(line)).slice(0, 1000);
    const onlyInRight = [...rightLines].filter((line) => !leftLines.has(line)).slice(0, 1000);
    return {
      left,
      right,
      leftBytes: leftFile.text.length,
      rightBytes: rightFile.text.length,
      onlyInLeft,
      onlyInRight,
      truncated: onlyInLeft.length >= 1000 || onlyInRight.length >= 1000,
    };
  }

  async previewFilter(input: {strictness?: string; offset?: number; limit?: number} = {}): Promise<{
    revision: string;
    files: Array<{
      index: number;
      strictness: string;
      text: string;
      totalLines: number;
      offset: number;
      limit: number;
    }>;
  }> {
    const raw = await this.bridge.call<
      | {files: Array<{index: number; strictness: string; text: string}>; saveState: unknown}
      | BridgeError
    >("exportVariants", [null], 180_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    const limit = Math.max(1, Math.min(Math.trunc(input.limit ?? 200), 5000));
    const wanted = input.strictness == null ? null : String(input.strictness);
    const files = raw.files
      .filter((file) => wanted == null || file.strictness === wanted)
      .map((file) => {
        const lines = String(file.text).split(/\r?\n/);
        return {
          index: file.index,
          strictness: file.strictness,
          text: lines.slice(offset, offset + limit).join("\n"),
          totalLines: lines.length,
          offset,
          limit,
        };
      });
    if (wanted != null && files.length === 0) throw new Error("STRICTNESS_NOT_FOUND");
    return {revision: revisionOf(raw.saveState), files};
  }

  async suggestContrast(entryId: string): Promise<{
    entryId: string;
    name: string;
    current: {textColor: string | null; backgroundColor: string | null; ratio: number};
    suggestions: Array<{textColor: string | null; backgroundColor: string | null; ratio: number}>;
  }> {
    if (!entryId) throw new Error("ENTRY_ID_REQUIRED");
    const raw = await this.bridge.call<
      | {
          entryId: string;
          name: string;
          current: {textColor: string | null; backgroundColor: string | null; ratio: number};
          suggestions: Array<{textColor: string | null; backgroundColor: string | null; ratio: number}>;
        }
      | BridgeError
    >("suggestContrast", [entryId], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async findUncoveredBaseTypes(input: {limit?: number} = {}): Promise<{
    total: number;
    dictionarySize: number;
    coveredCount: number;
    baseTypes: string[];
    truncated: boolean;
  }> {
    const raw = await this.bridge.call<
      | {total: number; dictionarySize: number; coveredCount: number; baseTypes: string[]; truncated: boolean}
      | BridgeError
    >("findUncoveredBaseTypes", [input], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async coverageReport(baseTypes: string[]): Promise<{
    revision: string;
    requested: number;
    covered: number;
    uncovered: string[];
    report: Array<Record<string, unknown>>;
  }> {
    if (!Array.isArray(baseTypes) || baseTypes.length === 0) throw new Error("BASE_TYPE_REQUIRED");
    const raw = await this.bridge.call<
      | {
          requested: number;
          covered: number;
          uncovered: string[];
          report: Array<Record<string, unknown>>;
        }
      | BridgeError
    >("coverageReport", [baseTypes], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {revision: revisionOf(await this.getState()), ...raw};
  }

  async searchRules(input: {
    query?: string;
    baseType?: string;
    class?: string;
    rarity?: string;
    ident?: string;
    value?: unknown;
    tier?: string;
    section?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{revision: string; total: number; rules: Array<Record<string, unknown>>}> {
    const raw = await this.bridge.call<
      {total: number; rules: Array<Record<string, unknown>>} | BridgeError
    >("searchRules", [input], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {revision: revisionOf(await this.getState()), total: raw.total, rules: raw.rules};
  }

  async findBaseType(baseType: string): Promise<{
    baseType: string;
    total: number;
    rules: Array<Record<string, unknown>>;
    tierLists: Array<Record<string, unknown>>;
    btmLayers: Array<Record<string, unknown>>;
    revision: string;
  }> {
    if (!baseType || baseType.trim().length === 0) throw new Error("BASE_TYPE_REQUIRED");
    const raw = await this.bridge.call<
      | {
          baseType: string;
          total: number;
          rules: Array<Record<string, unknown>>;
          tierLists: Array<Record<string, unknown>>;
          btmLayers: Array<Record<string, unknown>>;
          revision: string;
        }
      | BridgeError
    >("findBaseType", [baseType], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async doctor(): Promise<{
    ok: boolean;
    checks: Array<{name: string; ok: boolean; detail: string}>;
  }> {
    const checks: Array<{name: string; ok: boolean; detail: string}> = [];
    let status: Status | null = null;
    try {
      status = await this.status();
      checks.push({name: "browser", ok: true, detail: `${status.appVersion} on ${status.browser}`});
      checks.push({name: "login", ok: status.loggedIn, detail: status.userName ?? "not logged in"});
      checks.push({name: "bridge", ok: !!status.verified, detail: status.fingerprint});
      checks.push({name: "filter", ok: !!status.saveLoaded, detail: `${status.filterName} / ${status.strictness}`});
    } catch (error) {
      checks.push({name: "browser", ok: false, detail: error instanceof Error ? error.message : String(error)});
    }
    try {
      const open = await this.operations.listOpen();
      checks.push({name: "journal", ok: open.length === 0, detail: open.length === 0 ? "no open operations" : `${open.length} open`});
    } catch (error) {
      checks.push({name: "journal", ok: false, detail: error instanceof Error ? error.message : String(error)});
    }
    try {
      const snapshots = await this.store.listSnapshots(200);
      checks.push({name: "snapshots", ok: true, detail: `${snapshots.length} retained`});
    } catch (error) {
      checks.push({name: "snapshots", ok: false, detail: error instanceof Error ? error.message : String(error)});
    }
    for (const relative of ["state", "filters"]) {
      try {
        const info = await stat(path.join(this.store.root, relative));
        checks.push({name: `path:${relative}`, ok: info.isDirectory(), detail: path.join(this.store.root, relative)});
      } catch (error) {
        checks.push({name: `path:${relative}`, ok: false, detail: error instanceof Error ? error.message : String(error)});
      }
    }
    try {
      const lockPath = path.join(this.store.root, ".data", "filterblade-mcp.lock");
      const raw = await readFile(lockPath, "utf8");
      const lock = JSON.parse(raw) as {pid?: unknown};
      checks.push({name: "lock", ok: true, detail: `pid ${String(lock.pid ?? "unknown")}`});
    } catch (error) {
      checks.push({name: "lock", ok: true, detail: "no lock file visible"});
    }
    return {ok: checks.every((check) => check.ok), checks};
  }

  async filterStats(): Promise<{
    revision: string;
    entryCount: number;
    ruleCount: number;
    kinds: Record<string, number>;
    dataTypes: Record<string, number>;
    sections: Record<string, number>;
    visibility: {
      visible: number;
      hidden: number;
      inactive: number;
      frozen: number;
      disableDropSound: number;
    };
    styles: {
      textColors: Record<string, number>;
      borderColors: Record<string, number>;
      backgroundColors: Record<string, number>;
      fontSizes: Record<string, number>;
      styleCombos: Record<string, number>;
    };
    actions: {
      sounds: Record<string, number>;
      effects: Record<string, number>;
      minimaps: Record<string, number>;
    };
    uniqueBaseTypes: number;
    compiled: {bytes: number; lines: number};
    changeCount: number;
    tierListCount: number;
  }> {
    const raw = await this.bridge.call<
      | {
          revision: string;
          entryCount: number;
          ruleCount: number;
          kinds: Record<string, number>;
          dataTypes: Record<string, number>;
          sections: Record<string, number>;
          visibility: {
            visible: number;
            hidden: number;
            inactive: number;
            frozen: number;
            disableDropSound: number;
          };
          styles: {
            textColors: Record<string, number>;
            borderColors: Record<string, number>;
            backgroundColors: Record<string, number>;
            fontSizes: Record<string, number>;
            styleCombos: Record<string, number>;
          };
          actions: {
            sounds: Record<string, number>;
            effects: Record<string, number>;
            minimaps: Record<string, number>;
          };
          uniqueBaseTypes: number;
          compiled: {bytes: number; lines: number};
          changeCount: number;
          tierListCount: number;
        }
      | BridgeError
    >("filterStats", [], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async lintFilter(options: {
    maxLineLength?: number;
    maxIssues?: number;
    maxConditions?: number;
    maxConditionLines?: number;
  } = {}): Promise<LintResult> {
    const raw = await this.bridge.call<LintResult | {error: {code: string; message?: string}}>(
      "lintFilter",
      [options],
    );
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return lintResultSchema.parse(raw);
  }

  async listThemes(): Promise<ThemeListResult> {
    const raw = await this.bridge.call<ThemeListResult | BridgeError>("listThemes", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return themeListSchema.parse(raw);
  }

  private async themeCall<T>(
    tool: string,
    input: {expectedRevision: string; idempotencyKey?: string},
    call: (opId: string) => Promise<{data: T} | BridgeError>,
  ): Promise<T & {revision: string}> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    return this.runPageOperation({
      tool,
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    }, async (hooks) => {
      await this.ensureRevision(input.expectedRevision, tool);
      const current = await this.getState();
      const pre = await this.store.saveSnapshot(current, {
        label: `pre-${tool}`,
        tool,
        parentRevision: input.expectedRevision,
      });
      await this.rememberMutationBase(pre.revision);
      await hooks.markSent();
      const raw = await call(hooks.opId);
      const wrapped = await this.unwrapMutation<{data: T}>(raw, tool, input.expectedRevision, [
        "STATE_CHANGED",
        "THEME_NOT_FOUND",
        "THEME_EXISTS",
        "THEME_NAME_INVALID",
        "THEME_IN_USE",
        "THEME_NOT_CUSTOM",
        "THEME_STYLE_REQUIRED",
        "CONFIRM_REQUIRED",
        "NO_CHANGES",
        "PRESET_ID_REQUIRED",
        "PRESET_ALREADY_ACTIVE",
        "PRESET_NOT_ACTIVE",
        "PRESET_APPLY_FAILED",
        "PRESET_REMOVE_FAILED",
        "PRESET_UI_UNAVAILABLE",
        "PRESET_LIST_FAILED",
        "PRESET_SCOPE_INVALID",
        "PRESET_SAVE_FAILED",
        "PRESET_DELETE_FAILED",
        "PRESET_NOT_FOUND",
        "PRESET_ORDER_REQUIRED",
        "PRESET_ORDER_INVALID",
        "PRESET_ORDER_FAILED",
        "PRESET_HIDE_FAILED",
        "PRESET_UPDATE_FAILED",
        "PRESET_SHARING_UNAVAILABLE",
        "GAME_INVALID",
        "GAME_SWITCH_FAILED",
        "NOT_LOGGED_IN",
        "OPTION_TEXT_REQUIRED",
        "OPTION_FILE_TOO_LARGE",
        "OPTION_TEXT_INVALID",
        "OPTION_IMPORT_FAILED",
        "OPTION_FILE_UNAVAILABLE",
        "OPTION_TARGET_INVALID",
      ]);
      const data = wrapped.data;
      const post = await this.getState();
      const result = {...data, revision: revisionOf(post)} as T & {revision: string};
      await hooks.checkpoint(result, result.revision);
      await this.store.writeCurrent(post);
      return result;
    });
  }

  async listCustomSounds(): Promise<{sounds: Array<{name: string; hasData: boolean; dataType: string | null}>}> {
    const raw = await this.bridge.call<
      {sounds: Array<{name: string; hasData: boolean; dataType: string | null}>} | BridgeError
    >("listCustomSounds", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async uploadCustomSound(input: {name: string; base64: string; mime?: string}): Promise<{
    name: string;
    bytes: number;
    sounds: Array<{name: string; hasData: boolean}>;
  }> {
    if (!input.name || input.name.indexOf(".") < 0) throw new Error("SOUND_NAME_INVALID");
    if (!input.base64) throw new Error("SOUND_DATA_REQUIRED");
    const raw = await this.bridge.call<
      | {name: string; bytes: number; sounds: Array<{name: string; hasData: boolean}>}
      | BridgeError
    >("uploadCustomSound", [input.name, input.base64, input.mime ?? null], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async removeCustomSound(name: string): Promise<{
    removed: boolean;
    sounds: Array<{name: string; hasData: boolean}>;
  }> {
    if (!name) throw new Error("SOUND_NAME_REQUIRED");
    const raw = await this.bridge.call<
      {removed: boolean; sounds: Array<{name: string; hasData: boolean}>} | BridgeError
    >("removeCustomSound", [name], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async exportCustomSounds(input: {path?: string} = {}): Promise<{
    directory: string;
    files: Array<{path: string; name: string; bytes: number}>;
    errors: Array<{name: string; error: string}>;
  }> {
    const raw = await this.bridge.call<
      | {files: Array<{name: string; base64?: string; bytes?: number; error?: string}>}
      | BridgeError
    >("exportCustomSounds", [], 120_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    const directory = input.path
      ? assertInsideProject(this.store.root, input.path)
      : path.join(this.store.root, "filters", "sounds");
    await mkdir(directory, {recursive: true});
    const files: Array<{path: string; name: string; bytes: number}> = [];
    const errors: Array<{name: string; error: string}> = [];
    for (const file of raw.files) {
      if (file.error || !file.base64) {
        errors.push({name: file.name, error: file.error ?? "no data"});
        continue;
      }
      const safeName = path.basename(file.name).replace(/[^a-z0-9_. -]+/gi, "_");
      if (safeName.length === 0) {
        errors.push({name: file.name, error: "invalid name"});
        continue;
      }
      const target = path.join(directory, safeName);
      const buffer = Buffer.from(file.base64, "base64");
      await writeFile(target, buffer);
      files.push({path: target, name: safeName, bytes: buffer.length});
    }
    return {directory, files, errors};
  }

  async listPresets(input: {
    scope?: string;
    query?: string;
    author?: string;
    tags?: string[];
    minViews?: number;
    recentDays?: number;
    limit?: number;
    offset?: number;
  } = {}): Promise<{
    revision: string;
    scope: string;
    presets: Array<Record<string, unknown>>;
  }> {
    const raw = await this.bridge.call<
      {revision: string; scope: string; presets: Array<Record<string, unknown>>} | BridgeError
    >("listPresets", [input], 120_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async savePreset(input: {
    name: string;
    description?: string;
    tags?: number[];
    expectedRevision: string;
    confirm: string;
    idempotencyKey?: string;
  }): Promise<{
    beforeRevision: string;
    presetId: string;
    displayName: string;
    iterationCount: number;
    revision: string;
  }> {
    if (!input.name) throw new Error("PRESET_NAME_REQUIRED");
    if (input.confirm !== "SAVE") throw new Error("CONFIRM_REQUIRED: expected SAVE");
    return this.themeCall("fb_save_preset", input, (opId) =>
      this.bridge.call<{
        data: {beforeRevision: string; presetId: string; displayName: string; iterationCount: number};
      } | BridgeError>("savePreset", [{
        name: input.name,
        ...(input.description == null ? {} : {description: input.description}),
        ...(input.tags == null ? {} : {tags: input.tags}),
        expectedRevision: input.expectedRevision,
        confirm: input.confirm,
      }, opId], 180_000),
    );
  }

  async deletePreset(input: {
    presetId: string;
    expectedIterationCount: number;
    confirm: string;
    idempotencyKey?: string;
  }): Promise<{presetId: string; deleted: boolean; revision: string}> {
    if (!input.presetId) throw new Error("PRESET_ID_REQUIRED");
    if (input.confirm !== "DELETE") throw new Error("CONFIRM_REQUIRED: expected DELETE");
    const current = await this.status();
    return this.themeCall("fb_delete_preset", {expectedRevision: current.revision, ...input}, (opId) =>
      this.bridge.call<{data: {presetId: string; deleted: boolean}} | BridgeError>(
        "deletePreset",
        [input.presetId, input.expectedIterationCount, input.confirm, opId],
        180_000,
      ),
    );
  }

  async listPublicFilters(input: {
    query?: string;
    author?: string;
    tags?: string[];
    minViews?: number;
    recentDays?: number;
    limit?: number;
    offset?: number;
  } = {}): Promise<{
    revision: string;
    filters: Array<Record<string, unknown>>;
  }> {
    const raw = await this.bridge.call<
      {revision: string; filters: Array<Record<string, unknown>>} | BridgeError
    >("listPublicFilters", [input], 120_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async loadPublicFilter(input: {
    saveStateName: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{saveStateName: string; revision: string; changeCount: number}> {
    if (!input.saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    return this.runPageOperation({
      tool: "fb_load_public_filter",
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    }, async (hooks) => {
      await this.ensureRevision(input.expectedRevision, "fb_load_public_filter");
      const current = await this.getState();
      const pre = await this.store.saveSnapshot(current, {
        label: "pre-load-public",
        tool: "fb_load_public_filter",
        parentRevision: input.expectedRevision,
      });
      await this.rememberMutationBase(pre.revision);
      await hooks.markSent();
      const raw = await this.bridge.call<
        {revision: string; changeCount: number; saveState: unknown} | BridgeError
      >("loadPublicFilter", [input.saveStateName, input.expectedRevision, hooks.opId], 180_000);
      const loaded = await this.unwrapMutation<{revision: string; changeCount: number; saveState: unknown}>(
        raw,
        "fb_load_public_filter",
        input.expectedRevision,
        ["STATE_CHANGED", "MY_FILTERS_NOT_FOUND"],
      );
      const post = isSaveState(loaded.saveState) ? loaded.saveState : await this.getState();
      const result = {
        saveStateName: input.saveStateName,
        revision: revisionOf(post),
        changeCount: loaded.changeCount,
      };
      await hooks.checkpoint(result, result.revision);
      await this.store.writeCurrent(post);
      return result;
    });
  }

  async applyPreset(input: {
    presetId: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{
    beforeRevision: string;
    presetId: string;
    activePresets: string[];
    revision: string;
  }> {
    if (!input.presetId) throw new Error("PRESET_ID_REQUIRED");
    return this.themeCall("fb_apply_preset", input, (opId) =>
      this.bridge.call<{
        data: {beforeRevision: string; presetId: string; activePresets: string[]};
      } | BridgeError>("applyPreset", [input.presetId, input.expectedRevision, opId], 180_000),
    );
  }

  async removePreset(input: {
    presetId: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{
    beforeRevision: string;
    presetId: string;
    activePresets: string[];
    revision: string;
  }> {
    if (!input.presetId) throw new Error("PRESET_ID_REQUIRED");
    return this.themeCall("fb_remove_preset", input, (opId) =>
      this.bridge.call<{
        data: {beforeRevision: string; presetId: string; activePresets: string[]};
      } | BridgeError>("removePreset", [input.presetId, input.expectedRevision, opId], 180_000),
    );
  }

  async listActivePresets(): Promise<{
    revision: string;
    allPresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
    activePresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
    hiddenPresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
  }> {
    const raw = await this.bridge.call<{
      allPresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
      activePresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
      hiddenPresets: Array<{saveStateName: string; displayName: string; isHidden: boolean; changeCount: number}>;
    } | BridgeError>("listActivePresets", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {...raw, revision: (await this.status()).revision};
  }

  async reorderPresets(input: {
    order: string[];
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; order: string[]; revision: string}> {
    if (!Array.isArray(input.order) || input.order.length === 0) throw new Error("PRESET_ORDER_REQUIRED");
    return this.themeCall("fb_reorder_presets", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; order: string[]}} | BridgeError>(
        "reorderPresets",
        [input.order, input.expectedRevision, opId],
        120_000,
      ),
    );
  }

  async setPresetHidden(input: {
    presetId: string;
    hidden: boolean;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{
    beforeRevision: string;
    presetId: string;
    hidden: boolean;
    activePresets: string[];
    hiddenPresets: string[];
    revision: string;
  }> {
    if (!input.presetId) throw new Error("PRESET_ID_REQUIRED");
    return this.themeCall(input.hidden ? "fb_hide_preset" : "fb_unhide_preset", input, (opId) =>
      this.bridge.call<{
        data: {
          beforeRevision: string;
          presetId: string;
          hidden: boolean;
          activePresets: string[];
          hiddenPresets: string[];
        };
      } | BridgeError>("setPresetHidden", [input.presetId, input.hidden, input.expectedRevision, opId], 180_000),
    );
  }

  async updatePresetMetadata(input: {
    presetId: string;
    displayName?: string;
    description?: string;
    tags?: number[];
    isPublic?: boolean;
    expectedIterationCount: number;
    confirm: "UPDATE";
    idempotencyKey?: string;
  }): Promise<{
    presetId: string;
    displayName: string;
    description: string | null;
    tags: string[];
    isPublic: boolean;
    iterationCount: number;
    revision: string;
  }> {
    if (!input.presetId) throw new Error("PRESET_ID_REQUIRED");
    if (input.confirm !== "UPDATE") throw new Error("CONFIRM_REQUIRED: expected UPDATE");
    const current = await this.status();
    const patch = {
      ...(input.displayName == null ? {} : {displayName: input.displayName}),
      ...(input.description == null ? {} : {description: input.description}),
      ...(input.tags == null ? {} : {tags: input.tags}),
      ...(input.isPublic == null ? {} : {isPublic: input.isPublic}),
    };
    return this.themeCall("fb_update_preset_metadata", {expectedRevision: current.revision, ...input}, (opId) =>
      this.bridge.call<{
        data: {
          presetId: string;
          displayName: string;
          description: string | null;
          tags: string[];
          isPublic: boolean;
          iterationCount: number;
        };
      } | BridgeError>("updatePresetMetadata", [
        input.presetId,
        patch,
        input.expectedIterationCount,
        input.confirm,
        opId,
      ], 180_000),
    );
  }

  async presetSharing(presetId: string): Promise<{
    presetId: string;
    displayName: string;
    isPublic: boolean;
    link: string;
  }> {
    if (!presetId) throw new Error("PRESET_ID_REQUIRED");
    const raw = await this.bridge.call<{
      presetId: string;
      displayName: string;
      isPublic: boolean;
      link: string;
    } | BridgeError>("presetSharing", [presetId], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async listRuleTemplates(input: {query?: string; limit?: number; offset?: number} = {}): Promise<{
    revision: string;
    total: number;
    templates: Array<{
      key: string;
      name: string;
      internal: boolean;
      priorityIndex: number | null;
      defaultTarget: unknown;
      targets: unknown[];
      tierListGroup: number | null;
      integrationData: string[];
    }>;
  }> {
    const raw = await this.bridge.call<{
      total: number;
      templates: Array<{
        key: string;
        name: string;
        internal: boolean;
        priorityIndex: number | null;
        defaultTarget: unknown;
        targets: unknown[];
        tierListGroup: number | null;
        integrationData: string[];
      }>;
    } | BridgeError>("listRuleTemplates", [input], 60_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return {...raw, revision: (await this.status()).revision};
  }

  async listSaveStateIcons(): Promise<{count: number; icons: string[]}> {
    const raw = await this.bridge.call<{count: number; icons: string[]} | BridgeError>("listSaveStateIcons", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async listPresetTags(): Promise<{
    count: number;
    tags: Array<{tagID: number; name: string; category: string | null; isAdminOnly: boolean}>;
  }> {
    const raw = await this.bridge.call<{
      count: number;
      tags: Array<{tagID: number; name: string; category: string | null; isAdminOnly: boolean}>;
    } | BridgeError>("listPresetTags", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async listGames(): Promise<{current: string | null; games: Array<{id: string; name: string}>}> {
    const raw = await this.bridge.call<{
      current: string | null;
      games: Array<{id: string; name: string}>;
    } | BridgeError>("listGames", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async setGame(input: {
    game: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; previousGame: string; game: string; revision: string}> {
    if (input.game !== "Poe1" && input.game !== "Poe2") throw new Error("GAME_INVALID");
    return this.themeCall("fb_set_game", input, (opId) =>
      this.bridge.call<{
        data: {beforeRevision: string; previousGame: string; game: string};
      } | BridgeError>("setGame", [input.game, input.expectedRevision, opId], 120_000),
    );
  }

  async exportTheme(input: {styleId: string; path?: string}): Promise<{
    path: string;
    styleId: string;
    bytes: number;
  }> {
    const found = await this.getTheme(input.styleId);
    const theme = found.theme;
    const target = input.path
      ? assertInsideProject(this.store.root, input.path)
      : path.join(this.store.root, "filters", `theme-${String(theme.styleId || "custom").replace(/[^a-z0-9_.-]+/gi, "_")}.json`);
    if (path.extname(target).toLowerCase() !== ".json") throw new Error("THEME_TARGET_INVALID: expected .json");
    const payload = {
      format: "filterblade-theme",
      version: 1,
      styleId: theme.styleId,
      name: theme.name,
      style: theme.style,
      sound: theme.sound,
      effect: theme.effect,
      minimap: theme.minimap,
      disableDropSound: theme.disableDropSound,
    };
    await writeFile(target, JSON.stringify(payload, null, 2), "utf8");
    const info = await stat(target);
    return {path: target, styleId: String(theme.styleId), bytes: info.size};
  }

  async importTheme(input: {
    path: string;
    expectedRevision: string;
    name?: string;
    dryRun?: boolean;
  }): Promise<{
    path: string;
    styleId: string;
    name: string;
    revision: string;
    dryRun: boolean;
  }> {
    const source = assertInsideProject(this.store.root, input.path);
    const parsed = JSON.parse(await readFile(source, "utf8")) as Record<string, unknown>;
    if (parsed == null || typeof parsed !== "object") throw new Error("THEME_FILE_INVALID");
    const name = input.name ?? (parsed.name == null ? "" : String(parsed.name));
    if (!name) throw new Error("THEME_NAME_REQUIRED");
    const style = parsed.style && typeof parsed.style === "object" ? parsed.style as Record<string, unknown> : {};
    const styleInput: Record<string, unknown> = {
      ...style,
      ...(parsed.sound === undefined ? {} : {sound: parsed.sound}),
      ...(parsed.effect === undefined ? {} : {effect: parsed.effect}),
      ...(parsed.minimap === undefined ? {} : {minimap: parsed.minimap}),
      ...(parsed.disableDropSound === undefined ? {} : {disableDropSound: parsed.disableDropSound}),
    };
    if (input.dryRun) {
      return {path: input.path, styleId: "", name, revision: input.expectedRevision, dryRun: true};
    }
    const created = await this.createTheme({name, expectedRevision: input.expectedRevision});
    const styleId = String(created.theme.styleId);
    try {
      const edited = await this.editTheme({
        styleId,
        style: styleInput,
        expectedRevision: created.revision,
      });
      return {path: input.path, styleId, name, revision: edited.revision, dryRun: false};
    } catch (error) {
      const current = await this.status();
      await this.deleteTheme({styleId, confirm: "DELETE", expectedRevision: current.revision}).catch(() => undefined);
      throw error;
    }
  }

  async fixLint(input: {codes?: string[]; dryRun?: boolean} = {}): Promise<{
    planned: Array<{entryId: string; code: string; ident: string; lineIndex: number; identIndex: number}>;
    applied: number;
    dryRun: boolean;
    revision: string;
  }> {
    const wanted = new Set((input.codes ?? ["DUPLICATE_CONDITION", "EMPTY_BASE_TYPE_LIST"]).map(String));
    const lint = await this.lintFilter({maxIssues: 1000});
    const byEntry = new Map<string, Set<string>>();
    for (const issue of lint.issues) {
      if (!wanted.has(issue.code)) continue;
      const entryId = String(issue.entryId);
      if (entryId.length === 0) continue;
      if (!byEntry.has(entryId)) byEntry.set(entryId, new Set());
      byEntry.get(entryId)?.add(issue.code);
    }
    const planned: Array<{entryId: string; code: string; ident: string; lineIndex: number; identIndex: number}> = [];
    const ops: CustomRuleOp[] = [];
    const styleEdits: Array<{entryId: string; style: EditStyle}> = [];
    const lowContrastSeen = new Set<string>();
    for (const issue of lint.issues) {
      if (!wanted.has(issue.code)) continue;
      const entryId = String(issue.entryId);
      if (entryId.length === 0) continue;
      if (issue.code === "INVALID_STYLE_COMBO") {
        planned.push({entryId, code: "INVALID_STYLE_COMBO", ident: "styleCombo", lineIndex: -1, identIndex: -1});
        styleEdits.push({entryId, style: {styleCombo: null}});
      } else if (issue.code === "LOW_CONTRAST") {
        if (lowContrastSeen.has(entryId)) continue;
        lowContrastSeen.add(entryId);
        try {
          const contrast = await this.suggestContrast(entryId);
          const best = contrast.suggestions[0];
          if (!best) continue;
          planned.push({entryId, code: "LOW_CONTRAST", ident: "textColor", lineIndex: -1, identIndex: -1});
          styleEdits.push({
            entryId,
            style: {styleCombo: null, textColor: best.textColor, backgroundColor: best.backgroundColor},
          });
        } catch {
          continue;
        }
      }
    }
    for (const [entryId, codes] of byEntry) {
      let details: CustomRuleDetails;
      try {
        details = await this.getCustomRule(entryId);
      } catch (error) {
        continue;
      }
      const conditions = details.conditions ?? [];
      if (codes.has("EMPTY_BASE_TYPE_LIST")) {
        for (const condition of conditions) {
          if (condition.ident !== "BaseType" || !Array.isArray(condition.value) || condition.value.length > 0) continue;
          planned.push({entryId, code: "EMPTY_BASE_TYPE_LIST", ident: condition.ident, lineIndex: condition.lineIndex, identIndex: condition.identIndex});
          ops.push({op: "removeCondition", entryId, ident: condition.ident, lineIndex: condition.lineIndex, identIndex: condition.identIndex});
        }
      }
      if (codes.has("DUPLICATE_CONDITION")) {
        const seen = new Set<string>();
        for (const condition of conditions) {
          if (condition.kind !== "condition") continue;
          const key = [condition.ident, JSON.stringify(condition.operator), JSON.stringify(condition.value)].join("|");
          if (!seen.has(key)) {
            seen.add(key);
            continue;
          }
          planned.push({entryId, code: "DUPLICATE_CONDITION", ident: condition.ident, lineIndex: condition.lineIndex, identIndex: condition.identIndex});
          ops.push({op: "removeCondition", entryId, ident: condition.ident, lineIndex: condition.lineIndex, identIndex: condition.identIndex});
        }
      }
    }
    const current = await this.status();
    if (input.dryRun || (ops.length === 0 && styleEdits.length === 0)) {
      return {planned, applied: 0, dryRun: !!input.dryRun, revision: current.revision};
    }
    let revision = current.revision;
    let applied = 0;
    if (styleEdits.length > 0) {
      const styleResult = await this.editRules({
        expectedRevision: revision,
        edits: styleEdits,
        dryRun: false,
      });
      revision = styleResult.revision;
      applied += styleEdits.length;
    }
    if (ops.length > 0) {
      const result = await this.editCustomRule({
        expectedRevision: revision,
        ops,
        dryRun: false,
      });
      revision = result.revision;
      applied += ops.length;
    }
    return {planned, applied, dryRun: false, revision};
  }

  async listCustomThemes(): Promise<{
    revision: string;
    themes: Array<Record<string, unknown>>;
  }> {
    const raw = await this.bridge.call<
      {revision: string; themes: Array<Record<string, unknown>>} | BridgeError
    >("listCustomThemes", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async getTheme(styleId: string): Promise<{
    revision: string;
    theme: Record<string, unknown>;
  }> {
    if (!styleId) throw new Error("THEME_ID_REQUIRED");
    const raw = await this.bridge.call<
      {revision: string; theme: Record<string, unknown>} | BridgeError
    >("getTheme", [styleId]);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async createTheme(input: {
    name: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; theme: Record<string, unknown>; revision: string}> {
    if (!input.name) throw new Error("THEME_NAME_REQUIRED");
    return this.themeCall("fb_create_theme", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; theme: Record<string, unknown>}} | BridgeError>(
        "createTheme",
        [input.name, opId],
        120_000,
      ),
    );
  }

  async editTheme(input: {
    styleId: string;
    style: Record<string, unknown>;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; theme: Record<string, unknown>; revision: string}> {
    if (!input.styleId) throw new Error("THEME_ID_REQUIRED");
    if (input.style == null || Object.keys(input.style).length === 0) throw new Error("THEME_STYLE_REQUIRED");
    return this.themeCall("fb_edit_theme", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; theme: Record<string, unknown>}} | BridgeError>(
        "editTheme",
        [input.styleId, input.style, opId],
        120_000,
      ),
    );
  }

  async deleteTheme(input: {
    styleId: string;
    confirm: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; styleId: string; revision: string}> {
    if (!input.styleId) throw new Error("THEME_ID_REQUIRED");
    if (input.confirm !== "DELETE") throw new Error("CONFIRM_REQUIRED: expected DELETE");
    return this.themeCall("fb_delete_theme", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; styleId: string}} | BridgeError>(
        "deleteTheme",
        [input.styleId, input.confirm, opId],
        120_000,
      ),
    );
  }

  async renameTheme(input: {
    styleId: string;
    name: string;
    expectedRevision: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; theme: Record<string, unknown>; revision: string}> {
    if (!input.styleId) throw new Error("THEME_ID_REQUIRED");
    if (!input.name) throw new Error("THEME_NAME_REQUIRED");
    return this.themeCall("fb_rename_theme", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; theme: Record<string, unknown>}} | BridgeError>(
        "renameTheme",
        [input.styleId, input.name, opId],
        120_000,
      ),
    );
  }

  async setTheme(input: SetThemeInput): Promise<SetThemeResult> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!input.theme) throw new Error("THEME_REQUIRED");
    return this.runPageOperation({
      tool: "fb_set_theme",
      requestHash: revisionOf({theme: input.theme, dryRun: !!input.dryRun}),
      expectedRevision: input.expectedRevision,
      dryRun: !!input.dryRun,
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
    }, async (hooks) => {
      await hooks.markSent();
      const raw = await this.bridge.call<{data: unknown} | BridgeError>(
        "applyTheme",
        [input.theme, {expectedRevision: input.expectedRevision, dryRun: !!input.dryRun}],
        180_000,
      );
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const data = setThemeDataSchema.parse(raw.data);
      const result: SetThemeResult = {
        revision: data.revision,
        previousTheme: data.previousTheme,
        theme: data.theme,
        changes: data.changes as ChangeDiff[],
        dryRun: data.dryRun,
        operationId: hooks.opId,
      };
      if (!data.dryRun) {
        await this.store.saveSnapshot(data.saveState, {
          label: "post-theme",
          tool: "fb_set_theme",
          parentRevision: data.beforeRevision,
        }).catch(() => undefined);
      }
      await hooks.checkpoint(result, result.revision);
      return result;
    });
  }

  async explainItem(input: {itemText: string; areaLevel?: number}): Promise<{
    revision: string;
    areaLevel: number;
    item: Record<string, unknown>;
    matched: Record<string, unknown> | null;
    continueMatches: Array<Record<string, unknown>>;
  }> {
    if (!input.itemText || input.itemText.trim().length === 0) throw new Error("ITEM_TEXT_REQUIRED");
    const raw = await this.bridge.call<
      | {
          data: {
            revision: string;
            areaLevel: number;
            item: Record<string, unknown>;
            matched: Record<string, unknown> | null;
            continueMatches: Array<Record<string, unknown>>;
          };
        }
      | BridgeError
    >("explainItem", [input], 120_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw.data;
  }

  async simulate(input: SimulateInput = {}): Promise<SimulateResult> {
    const raw = await this.bridge.call<{data: unknown} | BridgeError>(
      "simulate",
      [input],
      180_000,
    );
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    const data = simulateResultSchema.parse(raw.data);
    const items = data.items as SimulatedItem[];
    const limit = Math.max(1, Math.min(Number(input.limit) || 100, 500));
    const returned = items.slice(0, limit);
    return {
      revision: data.revision,
      seed: data.seed,
      areaLevel: data.areaLevel,
      expensiveMode: data.expensiveMode,
      sections: data.sections,
      bonusModifiers: data.bonusModifiers,
      counts: data.counts,
      warnings: data.warnings,
      total: items.length,
      returned: returned.length,
      truncated: returned.length < items.length,
      items: returned,
    };
  }

  async listFilterBases(): Promise<FilterBasesResult> {
    const raw = await this.bridge.call<FilterBasesResult | BridgeError>("listFilterBases", []);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return filterBasesSchema.parse(raw);
  }

  async createFilter(input: CreateFilterInput): Promise<CreateFilterResult> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!input.baseFilter) throw new Error("BASE_FILTER_REQUIRED");
    if (!input.dryRun && input.confirm !== "CREATE") throw new Error("CONFIRM_REQUIRED: expected CREATE");
    return this.runPageOperation({
      tool: "fb_create_filter",
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      dryRun: !!input.dryRun,
    }, async (hooks) => {
      await hooks.markSent();
      const raw = await this.bridge.call<{data: unknown} | BridgeError>(
        "createFilter",
        [input, {expectedRevision: input.expectedRevision, dryRun: !!input.dryRun, confirm: input.confirm}],
        180_000,
      );
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const data = createFilterDataSchema.parse(raw.data);
      const result: CreateFilterResult = {
        revision: data.revision,
        dryRun: data.dryRun,
        baseFilter: data.baseFilter,
        baseFilterDisplayName: data.baseFilterDisplayName,
        strictness: data.strictness,
        theme: data.theme,
        changeCount: data.changeCount,
        previous: data.previous,
      };
      if (!data.dryRun) {
        await this.store.saveSnapshot(data.saveState, {
          label: "post-filter-create",
          tool: "fb_create_filter",
          parentRevision: data.beforeRevision,
        }).catch(() => undefined);
      }
      await hooks.checkpoint(result, result.revision);
      return result;
    });
  }

  private async editRulesInternal(input: EditRulesInput, skipFingerprint: boolean): Promise<EditResult> {
    const release = this.acquireMutation("fb_edit_rules");
    try {
      return await this.editRulesLocked(input, skipFingerprint);
    } finally {
      release();
    }
  }

  private async editRulesLocked(input: EditRulesInput, skipFingerprint: boolean): Promise<EditResult> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!Array.isArray(input.edits) || input.edits.length === 0) throw new Error("EDITS_REQUIRED");
    await this.requireWritable(skipFingerprint, true);
    await this.assertPageIdle();

    const before = await this.getState();
    const beforeRevision = revisionOf(before);
    const started = await this.operations.begin({
      tool: "fb_edit_rules",
      requestHash: revisionOf({
        edits: input.edits,
        dryRun: !!input.dryRun,
        allowInactive: !!input.allowInactive,
      }),
      idempotencyKey: input.idempotencyKey ?? null,
      expectedRevision: input.expectedRevision,
      preRevision: beforeRevision,
      dryRun: !!input.dryRun,
      activeOpIds: this.activeOperations,
    });
    if (started.cachedResult !== undefined) {
      return started.cachedResult as EditResult;
    }
    const opId = started.record.opId;

    let pre;
    try {
      pre = await this.store.saveSnapshot(before, {
        label: "pre-edit",
        tool: "fb_edit_rules",
        parentRevision: null,
      });
      await this.rememberMutationBase(pre.revision);
      await this.operations.attachSnapshot(opId, pre.id);
      await this.operations.markApplying(opId);
    } catch (error) {
      await this.operations.fail(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }

    let raw:
      | {data: {beforeRevision: string; revision: string; changes: ChangeDiff[]; dryRun: boolean; saveState: unknown}}
      | {error: {code: string; message?: string; details?: unknown}};
    try {
      raw = await this.bridge.call<
        | {data: {beforeRevision: string; revision: string; changes: ChangeDiff[]; dryRun: boolean; saveState: unknown}}
        | {error: {code: string; message?: string; details?: unknown}}
      >("applyEdits", [
        input.edits,
        {
          expectedRevision: input.expectedRevision,
          allowInactive: input.allowInactive ?? false,
          dryRun: input.dryRun ?? false,
          opId,
        },
      ], 120_000);
    } catch (error) {
      await this.operations.markUnknown(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }

    if (isBridgeError(raw)) {
      if (isKnownNotApplied(raw.error)) {
        await this.operations.fail(opId, errorMessage(raw.error)).catch(() => undefined);
      } else {
        await this.operations.markUnknown(opId, errorMessage(raw.error)).catch(() => undefined);
      }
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
    let result: EditResult;
    try {
      if (input.dryRun) {
        result = {
          revision: data.revision,
          changes: data.changes,
          snapshot: pre.id,
          dryRun: true,
          operationId: opId,
        };
      } else {
        const post = await this.store.saveSnapshot(data.saveState, {
          label: "post-edit",
          tool: "fb_edit_rules",
          parentRevision: pre.revision,
        });
        result = {
          revision: data.revision,
          changes: data.changes,
          snapshot: post.id,
          dryRun: false,
          operationId: opId,
        };
      }
      await this.operations.checkpointApplied(opId, result, result.revision);
    } catch (error) {
      await this.operations.markUnknown(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }

    try {
      if (!input.dryRun) await this.store.writeCurrent(data.saveState);
      await this.operations.complete(opId, result, result.revision);
      return result;
    } catch (error) {
      await this.operations.noteError(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }
  }

  async editCustomRule(input: CustomRuleEditInput): Promise<CustomRuleEditResult> {
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!Array.isArray(input.ops) || input.ops.length === 0) throw new Error("OPS_REQUIRED");
    const release = this.acquireMutation("fb_edit_custom_rule");
    try {
      await this.requireWritable(false, true);
      await this.assertPageIdle();

      const before = await this.getState();
      const beforeRevision = revisionOf(before);
      const requestHash = revisionOf({
        ops: input.ops,
        dryRun: !!input.dryRun,
      });
      const idHash = revisionOf({ops: input.ops});
      const started = await this.operations.begin({
        tool: "fb_edit_custom_rule",
        requestHash,
        idempotencyKey: input.idempotencyKey ?? null,
        expectedRevision: input.expectedRevision,
        preRevision: beforeRevision,
        dryRun: !!input.dryRun,
        activeOpIds: this.activeOperations,
      });
      if (started.cachedResult !== undefined) {
        return started.cachedResult as CustomRuleEditResult;
      }
      const opId = started.record.opId;

      let pre;
      try {
        pre = await this.store.saveSnapshot(before, {
          label: "pre-edit",
          tool: "fb_edit_custom_rule",
          parentRevision: null,
        });
        await this.rememberMutationBase(pre.revision);
        await this.operations.attachSnapshot(opId, pre.id);
        await this.operations.markApplying(opId);
      } catch (error) {
        await this.operations.fail(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
        throw error;
      }

      let raw:
        | {data: {beforeRevision: string; revision: string; changes: CustomRuleChange[]; createdEntryId?: string | null; dryRun: boolean; saveState: unknown}}
        | {error: {code: string; message?: string; details?: unknown}};
      try {
        raw = await this.bridge.call<
          | {data: {beforeRevision: string; revision: string; changes: CustomRuleChange[]; createdEntryId?: string | null; dryRun: boolean; saveState: unknown}}
          | {error: {code: string; message?: string; details?: unknown}}
        >("applyCustomRuleEdits", [
          input.ops,
          {
            expectedRevision: input.expectedRevision,
            dryRun: input.dryRun ?? false,
            allowInactive: input.allowInactive ?? false,
            requestHash,
            idHash,
            opId,
          },
        ], 120_000);
      } catch (error) {
        await this.operations.markUnknown(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
        throw error;
      }

      if (isBridgeError(raw)) {
        if (isKnownNotApplied(raw.error)) {
          await this.operations.fail(opId, errorMessage(raw.error)).catch(() => undefined);
        } else {
          await this.operations.markUnknown(opId, errorMessage(raw.error)).catch(() => undefined);
        }
        if (raw.error.code === "STATE_CHANGED") {
          const current = await this.getState();
          await this.store.saveSnapshot(current, {
            label: `human@${new Date().toISOString()}`,
            tool: "fb_edit_custom_rule",
            parentRevision: input.expectedRevision,
          });
        }
        throw new Error(errorMessage(raw.error));
      }

      const data = raw.data;
      let result: CustomRuleEditResult;
      try {
        if (input.dryRun) {
          result = {
            revision: data.revision,
            changes: data.changes,
            ...(data.createdEntryId == null ? {} : {createdEntryId: data.createdEntryId}),
            snapshot: pre.id,
            dryRun: true,
            operationId: opId,
          };
        } else {
          const post = await this.store.saveSnapshot(data.saveState, {
            label: "post-edit",
            tool: "fb_edit_custom_rule",
            parentRevision: pre.revision,
          });
          result = {
            revision: data.revision,
            changes: data.changes,
            ...(data.createdEntryId == null ? {} : {createdEntryId: data.createdEntryId}),
            snapshot: post.id,
            dryRun: false,
            operationId: opId,
          };
        }
        await this.operations.checkpointApplied(opId, result, result.revision);
      } catch (error) {
        await this.operations.markUnknown(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
        throw error;
      }

      try {
        if (!input.dryRun) await this.store.writeCurrent(data.saveState);
        await this.operations.complete(opId, result, result.revision);
        return result;
      } catch (error) {
        await this.operations.noteError(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
        throw error;
      }
    } finally {
      release();
    }
  }

  async editBtm(input: BtmEditInput): Promise<BtmEditResult> {
    if (!Array.isArray(input.ops) || input.ops.length === 0) throw new Error("OPS_REQUIRED");
    return this.editTiering({
      tool: "fb_edit_btm",
      input,
      requestHash: revisionOf({
        btmName: input.btmName,
        ops: input.ops,
        dryRun: !!input.dryRun,
      }),
      call: (opId) => this.tiering.editBtm(input, opId),
    });
  }

  async editBtmLayer(input: BtmLayerEditInput): Promise<BtmLayerEditResult> {
    const result = await this.editTiering<BtmLayerEditChange>({
      tool: "fb_edit_btm_layer",
      input,
      requestHash: revisionOf({
        btmName: input.btmName,
        op: input.op,
        dryRun: !!input.dryRun,
      }),
      call: async (opId) => {
        const payload = await this.tiering.editBtmLayer(input, opId);
        return {
          revision: payload.revision,
          changes: [payload.change],
          dryRun: payload.dryRun,
          saveState: payload.saveState,
        };
      },
    });
    const change = result.changes[0];
    if (!change) throw new Error("BTM_LAYER_CHANGE_MISSING");
    return {
      revision: result.revision,
      change,
      snapshot: result.snapshot,
      dryRun: result.dryRun,
      operationId: result.operationId,
    };
  }

  async editTierList(input: TierListEditInput): Promise<TierListEditResult> {
    if (!Array.isArray(input.ops) || input.ops.length === 0) throw new Error("OPS_REQUIRED");
    return this.editTiering({
      tool: "fb_edit_tier_list",
      input,
      requestHash: revisionOf({
        tierListId: String(input.tierListId),
        ops: input.ops,
        dryRun: !!input.dryRun,
      }),
      call: (opId) => this.tiering.editTierList(input, opId),
    });
  }

  async editTierStructure(input: TierStructureEditInput): Promise<TierStructureEditResult> {
    if (!Array.isArray(input.ops) || input.ops.length === 0) throw new Error("OPS_REQUIRED");
    if (input.ops.length !== 1) throw new Error("STRUCTURE_BATCH_UNSUPPORTED");
    const result = await this.editTiering({
      tool: "fb_edit_tier_structure",
      input,
      requestHash: revisionOf({
        tierListId: String(input.tierListId),
        ops: input.ops,
        dryRun: !!input.dryRun,
      }),
      call: (opId) => this.tiering.editTierStructure(input, opId),
    });
    return {...result, changes: result.changes as TierStructureChange[]};
  }

  private async editTiering<TChange>(args: {
    tool: string;
    input: {expectedRevision: string; dryRun?: boolean; idempotencyKey?: string};
    requestHash: string;
    call: (opId: string) => Promise<{
      revision: string;
      changes: TChange[];
      createdEntryId?: string | null;
      dryRun: boolean;
      saveState: unknown;
    }>;
  }): Promise<{
    revision: string;
    changes: TChange[];
    createdEntryId?: string | null;
    snapshot: string;
    dryRun: boolean;
    operationId: string;
  }> {
    const release = this.acquireMutation(args.tool);
    try {
      return await this.editTieringLocked(args);
    } finally {
      release();
    }
  }

  private async editTieringLocked<TChange>(args: {
    tool: string;
    input: {expectedRevision: string; dryRun?: boolean; idempotencyKey?: string};
    requestHash: string;
    call: (opId: string) => Promise<{
      revision: string;
      changes: TChange[];
      createdEntryId?: string | null;
      dryRun: boolean;
      saveState: unknown;
    }>;
  }): Promise<{
    revision: string;
    changes: TChange[];
    createdEntryId?: string | null;
    snapshot: string;
    dryRun: boolean;
    operationId: string;
  }> {
    if (!args.input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    await this.requireWritable(false, true);
    await this.assertPageIdle();

    const before = await this.getState();
    const beforeRevision = revisionOf(before);
    const started = await this.operations.begin({
      tool: args.tool,
      requestHash: args.requestHash,
      idempotencyKey: args.input.idempotencyKey ?? null,
      expectedRevision: args.input.expectedRevision,
      preRevision: beforeRevision,
      dryRun: !!args.input.dryRun,
      activeOpIds: this.activeOperations,
    });
    if (started.cachedResult !== undefined) {
      return started.cachedResult as {
        revision: string;
        changes: TChange[];
        createdEntryId?: string | null;
        snapshot: string;
        dryRun: boolean;
        operationId: string;
      };
    }
    const opId = started.record.opId;

    let pre;
    try {
      pre = await this.store.saveSnapshot(before, {
        label: `pre-${args.tool}`,
        tool: args.tool,
        parentRevision: args.input.expectedRevision,
      });
      await this.rememberMutationBase(pre.revision);
      await this.operations.attachSnapshot(opId, pre.id);
      await this.operations.markApplying(opId);
    } catch (error) {
      await this.operations.fail(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      throw error;
    }

    let data: {
      revision: string;
      changes: TChange[];
      createdEntryId?: string | null;
      dryRun: boolean;
      saveState: unknown;
    };
    try {
      data = await args.call(opId);
    } catch (error) {
      if (error instanceof TieringError && this.isTieringNotApplied(error)) {
        await this.operations.fail(opId, error.message).catch(() => undefined);
      } else {
        await this.operations.markUnknown(opId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      }
      throw error;
    }

    if (!isSaveState(data.saveState)) {
      await this.operations.markUnknown(opId, "STATE_INVALID: tiering edit returned no saveState").catch(() => undefined);
      throw new Error("STATE_INVALID: tiering edit returned no saveState");
    }
    const postRevision = revisionOf(data.saveState);
    if (data.revision !== postRevision) {
      await this.operations.markUnknown(
        opId,
        `REVISION_MISMATCH: reported ${data.revision}, computed ${postRevision}`,
      ).catch(() => undefined);
      throw new Error(`REVISION_MISMATCH: reported ${data.revision}, computed ${postRevision}`);
    }
    if (data.dryRun !== !!args.input.dryRun) {
      await this.operations.markUnknown(opId, "DRY_RUN_MISMATCH").catch(() => undefined);
      throw new Error("DRY_RUN_MISMATCH");
    }
    if (data.dryRun) {
      const beforeContent = contentRevision(before);
      const restoredContent = contentRevision(data.saveState);
      if (beforeContent == null || restoredContent == null || beforeContent !== restoredContent) {
        await this.operations.markUnknown(
          opId,
          `ROLLBACK_FAILED: dry run restored content ${restoredContent}, expected ${beforeContent}`,
        ).catch(() => undefined);
        throw new Error(
          `ROLLBACK_FAILED: dry run restored content ${restoredContent}, expected ${beforeContent}`,
        );
      }
    }

    let checkpointed = false;
    try {
      let snapshot = pre.id;
      if (!data.dryRun) {
        const post = await this.store.saveSnapshot(data.saveState, {
          label: `post-${args.tool}`,
          tool: args.tool,
          parentRevision: pre.revision,
        });
        snapshot = post.id;
      }
      const result = {
        revision: postRevision,
        changes: data.changes,
        ...(data.createdEntryId == null ? {} : {createdEntryId: data.createdEntryId}),
        snapshot,
        dryRun: data.dryRun,
        operationId: opId,
      };
      await this.operations.checkpointApplied(opId, result, postRevision);
      checkpointed = true;
      if (!data.dryRun) await this.store.writeCurrent(data.saveState);
      await this.operations.complete(opId, result, postRevision);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (checkpointed) {
        await this.operations.noteError(opId, message).catch(() => undefined);
      } else {
        await this.operations.markUnknown(opId, message).catch(() => undefined);
      }
      throw error;
    }
  }

  private isTieringNotApplied(error: TieringError): boolean {
    if (error.code === "POSTCONDITION_FAILED" || error.code === "EDIT_FAILED") {
      const details = error.details;
      return details != null && typeof details === "object" && (details as {rolledBack?: unknown}).rolledBack === true;
    }
    return [
      "STATE_CHANGED",
      "FILTERBLADE_NOT_LOADED",
      "CUSTOMIZER_NOT_LOADED",
      "OPS_REQUIRED",
      "OPS_INVALID",
      "BASE_TYPE_NOT_FOUND",
      "BASE_TYPE_NOT_APPLICABLE",
      "TIER_OUT_OF_RANGE",
      "TIER_EMPTY",
      "BTM_MODE_INVALID",
      "BTM_NOT_FOUND",
      "BTM_DEFINITIONS_UNAVAILABLE",
      "BTM_TIER_ENTRY_MISSING",
      "BTM_DATA_UNAVAILABLE",
      "BTM_UI_UNAVAILABLE",
      "BASE_TYPE_NOT_IN_BTM",
      "BASE_TYPE_ALREADY_ASSIGNED",
      "BASE_TYPE_NOT_ASSIGNED",
      "BTM_CATCHALL_UNAVAILABLE",
      "BTM_TIER_NOT_REPRESENTABLE",
      "BTM_LAYER_NOOP",
      "BTM_LAYER_OP_UNSUPPORTED",
      "DUPLICATE_TARGET",
      "NO_CHANGES",
      "TIER_LIST_NOT_EDITABLE",
      "TIER_TARGET_REQUIRED",
      "TIER_TARGET_NOT_FOUND",
      "TIER_NOT_FOUND",
      "TIER_TARGET_AMBIGUOUS",
      "TIER_STRUCTURE_UNSUPPORTED",
      "TIER_FIXED_NOT_STRUCTURAL",
      "TIER_REORDER_INVALID",
      "TIER_REORDER_NOT_A_TIER_LIST",
      "TIER_MOVE_TARGET_REQUIRED",
      "TIER_MOVE_TARGET_INVALID",
      "TIER_MOVE_TARGET_AMBIGUOUS",
      "TIER_HIDDEN_NOT_DELETABLE",
      "TIER_NOT_EMPTY",
      "STRUCTURE_BATCH_UNSUPPORTED",
      "NAME_INVALID",
      "TIER_LIST_ITEM_AMBIGUOUS",
      "BASE_TYPE_NOT_IN_TIER_LIST",
      "BASE_TYPE_ALREADY_IN_TIER_LIST",
      "BASE_TYPE_ALREADY_HIDDEN",
    ].includes(error.code);
  }

  async saveState(targetPath?: string): Promise<{path: string; revision: string; changeCount: number; roundTrip: "ok"}> {
    const release = this.acquireMutation("fb_save_state");
    try {
      return await this.saveStateLocked(targetPath);
    } finally {
      release();
    }
  }

  private async saveStateLocked(targetPath?: string): Promise<{path: string; revision: string; changeCount: number; roundTrip: "ok"}> {
    const state = await this.getState();
    const revision = revisionOf(state);
    const target = targetPath ? assertInsideProject(this.store.root, targetPath) : this.store.currentFile;
    if (target !== this.store.currentFile) {
      if (path.extname(target).toLowerCase() !== ".filterbladesavefile") {
        throw new Error(`STATE_TARGET_INVALID: ${target}`);
      }
      try {
        const info = await stat(target);
        if (info.isFile()) {
          const existing = await readSaveStateFile(target);
          await this.store.saveSnapshot(existing.outer, {
            label: "pre-overwrite",
            tool: "fb_save_state",
            parentRevision: null,
          });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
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

  private loadStateSpec(
    path: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string},
  ): PageOperationSpec<LoadStateResult> {
    return {
      input: {
        tool: "fb_load_state",
        requestHash: revisionOf({
          path,
          expectedRevision,
          allowBaseMismatch: !!opts.allowBaseMismatch,
        }),
        expectedRevision,
        ...(opts.idempotencyKey == null ? {} : {idempotencyKey: opts.idempotencyKey}),
      },
      run: (hooks) => this.loadStateInternal(path, expectedRevision, opts, false, true, hooks),
    };
  }

  async loadState(
    path: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string} = {},
  ): Promise<LoadStateResult> {
    const spec = this.loadStateSpec(path, expectedRevision, opts);
    return this.runPageOperation(spec.input, spec.run);
  }

  async startLoadState(
    path: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string} = {},
  ): Promise<StartedOperation> {
    return this.startPageOperation(this.loadStateSpec(path, expectedRevision, opts));
  }

  private async loadStateInternal(
    path: string,
    expectedRevision: string,
    opts: {allowBaseMismatch?: boolean},
    skipFingerprint: boolean,
    allowOpenOperation = false,
    hooks?: PageOperationHooks<LoadStateResult>,
  ): Promise<LoadStateResult> {
    await this.requireWritable(skipFingerprint, allowOpenOperation);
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
    await this.rememberMutationBase(preLoad.revision);
    await hooks?.markSent();

    const raw = await this.bridge.call<
      {revision: string; changeCount: number; saveState: unknown} | BridgeError
    >("loadState", [parsed.raw, expectedRevision, hooks?.opId], 120_000);
    const loaded = await this.unwrapMutation<{revision: string; changeCount: number; saveState: unknown}>(
      raw,
      "fb_load_state",
      expectedRevision,
      ["FILTERBLADE_NOT_LOADED", "STATE_CHANGED"],
    );
    if (!isSaveState(loaded.saveState)) throw new Error("STATE_INVALID: load returned no saveState");
    const afterRevision = revisionOf(loaded.saveState);
    if (loaded.revision !== afterRevision) {
      warnings.push(`bridge revision mismatch: reported ${loaded.revision}, computed ${afterRevision}`);
    }
    const fileContent = contentRevision(parsed.outer);
    const pageContent = contentRevision(loaded.saveState);
    if (fileContent != null && pageContent != null && fileContent !== pageContent) {
      warnings.push(`load fixpoint mismatch: file ${fileContent}, page ${pageContent}`);
    }
    if (loaded.changeCount < before.changeCount) {
      warnings.push(`dropped changes: before ${before.changeCount}, after ${loaded.changeCount}`);
    }
    const result = {revision: afterRevision, changeCount: loaded.changeCount, warnings};
    await hooks?.checkpoint(result, afterRevision);
    await this.store.writeCurrent(loaded.saveState);
    return result;
  }

  async exportOptionFile(input: {path?: string} = {}): Promise<{
    path: string;
    bytes: number;
    lineCount: number;
  }> {
    const raw = await this.bridge.call<{fileName: string; text: string} | BridgeError>(
      "exportOptionFile",
      [],
      60_000,
    );
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    const target = input.path
      ? assertInsideProject(this.store.root, input.path)
      : path.join(this.store.root, "filters", `option-${Date.now()}.options`);
    if (path.extname(target).toLowerCase() !== ".options") {
      throw new Error("OPTION_TARGET_INVALID: expected .options");
    }
    await writeFile(target, raw.text, "utf8");
    const info = await stat(target);
    return {path: target, bytes: info.size, lineCount: raw.text.split(/\r?\n/).length};
  }

  async importOptionFile(input: {
    path: string;
    expectedRevision: string;
    confirm: string;
    idempotencyKey?: string;
  }): Promise<{beforeRevision: string; revision: string; lineCount: number}> {
    if (input.confirm !== "IMPORT") throw new Error("CONFIRM_REQUIRED: expected IMPORT");
    if (!input.path) throw new Error("OPTION_PATH_REQUIRED");
    if (!/\.options$/i.test(input.path)) throw new Error("OPTION_FILE_TYPE_REQUIRED: .options");
    const source = assertInsideProject(this.store.root, input.path);
    const info = await stat(source);
    if (!info.isFile()) throw new Error("OPTION_PATH_NOT_FILE");
    if (info.size > 5_000_000) throw new Error(`OPTION_FILE_TOO_LARGE: ${info.size} > 5000000`);
    const text = await readFile(source, "utf8");
    return this.themeCall("fb_import_option_file", input, (opId) =>
      this.bridge.call<{data: {beforeRevision: string; lineCount: number}} | BridgeError>(
        "importOptionFile",
        [text, input.expectedRevision, opId],
        180_000,
      ),
    );
  }

  async importFilter(input: {
    path: string;
    expectedRevision: string;
    confirm: string;
    idempotencyKey?: string;
  }): Promise<{
    path: string;
    bytes: number;
    filterName: string;
    strictness: string;
    entryCount: number;
    warning: string | null;
    beforeRevision: string;
    revision: string;
  }> {
    if (input.confirm !== "IMPORT") throw new Error("CONFIRM_REQUIRED: expected IMPORT");
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (!input.path) throw new Error("IMPORT_PATH_REQUIRED");
    if (!/\.filter$/i.test(input.path)) throw new Error("IMPORT_FILE_TYPE_REQUIRED: .filter");
    const filePath = assertInsideProject(this.store.root, input.path);
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("IMPORT_PATH_NOT_FILE");
    if (info.size > 5_000_000) throw new Error(`IMPORT_FILE_TOO_LARGE: ${info.size} > 5000000`);
    const text = await readFile(filePath, "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes === 0) throw new Error("IMPORT_TEXT_REQUIRED");
    return this.runPageOperation({
      tool: "fb_import_filter",
      requestHash: revisionOf({path: input.path, text}),
      expectedRevision: input.expectedRevision,
      ...(input.idempotencyKey == null ? {} : {idempotencyKey: input.idempotencyKey}),
      revisionObservable: false,
    }, async (hooks) => {
      await this.ensureRevision(input.expectedRevision, "fb_import_filter");
      const current = await this.getState();
      const pre = await this.store.saveSnapshot(current, {
        label: "pre-import",
        tool: "fb_import_filter",
        parentRevision: input.expectedRevision,
      });
      await this.rememberMutationBase(pre.revision);
      await hooks.markSent();
      const raw = await this.bridge.call<
        | {
            data: {
              beforeRevision: string;
              revision: string;
              filterName: string;
              strictness: string;
              entryCount: number;
              warning: string | null;
            };
          }
        | BridgeError
      >("importFilterText", [text, {expectedRevision: input.expectedRevision, opId: hooks.opId}], 180_000);
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const post = await this.getState();
      const result = {
        path: input.path,
        bytes,
        filterName: raw.data.filterName,
        strictness: raw.data.strictness,
        entryCount: raw.data.entryCount,
        warning: raw.data.warning ?? null,
        beforeRevision: raw.data.beforeRevision,
        revision: revisionOf(post),
      };
      await hooks.checkpoint(result, result.revision);
      await this.store.writeCurrent(post);
      return result;
    });
  }

  async listSnapshots(limit?: number): Promise<SnapshotMeta[]> {
    return this.store.listSnapshots(limit);
  }

  async pruneSnapshots(input: {keep: number; dryRun?: boolean}): Promise<{
    kept: number;
    removed: number;
    protectedCount: number;
    removedIds: string[];
    dryRun: boolean;
  }> {
    const keep = Math.max(1, Math.min(Math.trunc(input.keep), 200));
    const snapshots = await this.store.listSnapshots(200);
    const open = await this.operations.listOpen();
    const protectedIds = new Set<string>();
    for (const record of open) {
      if (record.preSnapshotId) protectedIds.add(record.preSnapshotId.replace(/^sha256:/, ""));
    }
    const candidates = snapshots.slice(keep).filter((snapshot) => !protectedIds.has(snapshot.id));
    if (!input.dryRun) {
      for (const snapshot of candidates) {
        await this.store.deleteSnapshot(snapshot.id);
      }
    }
    return {
      kept: Math.min(keep, snapshots.length),
      removed: candidates.length,
      protectedCount: protectedIds.size,
      removedIds: candidates.map((snapshot) => snapshot.id),
      dryRun: !!input.dryRun,
    };
  }

  async tagSnapshot(snapshotId: string, label: string): Promise<SnapshotMeta> {
    if (!snapshotId) throw new Error("SNAPSHOT_ID_REQUIRED");
    if (!label || label.trim().length === 0) throw new Error("SNAPSHOT_LABEL_REQUIRED");
    return this.store.tagSnapshot(snapshotId, label.trim());
  }

  async restoreLatest(expectedRevision: string): Promise<RevertResult> {
    if (!expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    const [latest] = await this.store.listSnapshots(1);
    if (!latest) throw new Error("SNAPSHOT_NOT_FOUND");
    return this.revert(latest.id, expectedRevision);
  }

  async exportSnapshot(input: {snapshotId: string; path?: string}): Promise<{
    path: string;
    snapshotId: string;
    revision: string;
    bytes: number;
  }> {
    if (!input.snapshotId) throw new Error("SNAPSHOT_ID_REQUIRED");
    const snapshot = await this.store.readSnapshot(input.snapshotId);
    const safeId = input.snapshotId.replace(/^sha256:/, "").replace(/[^a-z0-9]+/gi, "_");
    const targetPath = input.path
      ? assertInsideProject(this.store.root, input.path)
      : path.join(this.store.root, "filters", `snapshot-${safeId}-${Date.now()}.filterBladeSaveFile`);
    if (path.extname(targetPath).toLowerCase() !== ".filterbladesavefile") {
      throw new Error("STATE_TARGET_INVALID: expected .filterBladeSaveFile");
    }
    await writeSaveStateFile(targetPath, snapshot);
    const info = await stat(targetPath);
    return {
      path: targetPath,
      snapshotId: input.snapshotId,
      revision: revisionOf(snapshot),
      bytes: info.size,
    };
  }

  async getRuleHistory(entryId: string, limit = 20): Promise<{
    entryId: string;
    name: string;
    itemTag: string;
    scanned: number;
    truncated: boolean;
    history: Array<{
      snapshotId: string;
      label: string;
      ts: string;
      revision: string;
      changes: ChangeDiff[];
    }>;
  }> {
    if (!entryId) throw new Error("ENTRY_ID_REQUIRED");
    const entry = await this.getEntry(entryId);
    const keys = new Set([
      String(entryId),
      entry.name,
      entry.itemTag,
    ].filter((value) => value != null && String(value).length > 0).map(String));
    const maxSnapshots = Math.max(1, Math.min(Math.trunc(limit), 50));
    const snapshots = await this.store.listSnapshots(maxSnapshots);
    const states: Array<{snapshot: SnapshotMeta | null; state: unknown}> = [
      {snapshot: null, state: await this.getState()},
    ];
    for (const snapshot of snapshots) {
      states.push({snapshot, state: await this.store.readSnapshot(snapshot.id)});
    }
    const history: Array<{
      snapshotId: string;
      label: string;
      ts: string;
      revision: string;
      changes: ChangeDiff[];
    }> = [];
    for (let index = 0; index < states.length - 1; index++) {
      const current = states[index]!;
      const previous = states[index + 1]!;
      const changes = diffSaveStates(previous.state, current.state).filter((change) =>
        keys.has(String(change.ruleId)) || String(change.ruleId).includes(String(entryId)),
      );
      if (changes.length === 0) continue;
      const snapshot = current.snapshot;
      history.push({
        snapshotId: snapshot ? snapshot.id : "live",
        label: snapshot ? snapshot.label : "live",
        ts: snapshot ? snapshot.ts : new Date().toISOString(),
        revision: snapshot ? snapshot.revision : revisionOf(current.state),
        changes,
      });
    }
    return {
      entryId: String(entry.entryId),
      name: entry.name,
      itemTag: entry.itemTag,
      scanned: states.length,
      truncated: snapshots.length >= maxSnapshots,
      history,
    };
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
    } else {
      const baseRevision = this.lastMutationBaseRevision ?? (await this.store.readDiffBase());
      if (baseRevision) {
        const base = (await this.store.listSnapshots()).find(
          (snapshot) => snapshot.revision === baseRevision,
        );
        if (!base) throw new Error("SNAPSHOT_NOT_FOUND");
        from = await this.store.readSnapshot(base.id);
      } else {
        const latest = (await this.store.listSnapshots(1))[0];
        if (!latest) throw new Error("SNAPSHOT_NOT_FOUND");
        from = await this.store.readSnapshot(latest.id);
      }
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

  async diffFiles(input: {left: string; right: string}): Promise<{
    leftRevision: string;
    rightRevision: string;
    changes: ChangeDiff[];
    textDiff: string;
  }> {
    if (!input.left || !input.right) throw new Error("DIFF_FILES_REQUIRED");
    const leftPath = assertInsideProject(this.store.root, input.left);
    const rightPath = assertInsideProject(this.store.root, input.right);
    const [left, right] = await Promise.all([
      readSaveStateFile(leftPath),
      readSaveStateFile(rightPath),
    ]);
    const changes = diffSaveStates(left.outer, right.outer);
    return {
      leftRevision: revisionOf(left.outer),
      rightRevision: revisionOf(right.outer),
      changes,
      textDiff: textDiffOfChanges(changes),
    };
  }

  async diffLiveFile(input: {path: string}): Promise<{
    fileRevision: string;
    liveRevision: string;
    changes: ChangeDiff[];
    textDiff: string;
  }> {
    if (!input.path) throw new Error("DIFF_FILE_REQUIRED");
    const filePath = assertInsideProject(this.store.root, input.path);
    const file = await readSaveStateFile(filePath);
    const live = await this.getState();
    const changes = diffSaveStates(file.outer, live);
    return {
      fileRevision: revisionOf(file.outer),
      liveRevision: revisionOf(live),
      changes,
      textDiff: textDiffOfChanges(changes),
    };
  }

  private revertSpec(snapshotId: string, expectedRevision: string, idempotencyKey?: string): PageOperationSpec<RevertResult> {
    return {
      input: {
        tool: "fb_revert",
        requestHash: revisionOf({snapshotId, expectedRevision}),
        expectedRevision,
        ...(idempotencyKey == null ? {} : {idempotencyKey}),
      },
      run: (hooks) => this.revertInternal(snapshotId, expectedRevision, hooks),
    };
  }

  async revert(
    snapshotId: string,
    expectedRevision: string,
    idempotencyKey?: string,
  ): Promise<RevertResult> {
    const spec = this.revertSpec(snapshotId, expectedRevision, idempotencyKey);
    return this.runPageOperation(spec.input, spec.run);
  }

  async startRevert(
    snapshotId: string,
    expectedRevision: string,
    idempotencyKey?: string,
  ): Promise<StartedOperation> {
    return this.startPageOperation(this.revertSpec(snapshotId, expectedRevision, idempotencyKey));
  }

  private async revertInternal(
    snapshotId: string,
    expectedRevision: string,
    hooks?: PageOperationHooks<RevertResult>,
  ): Promise<RevertResult> {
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
    await this.rememberMutationBase(preRevert.revision);
    await hooks?.markSent();
    const raw = await this.bridge.call<
      {revision: string; changeCount: number; saveState: unknown} | BridgeError
    >("loadState", [JSON.stringify(snapshot), expectedRevision, hooks?.opId], 120_000);
    const loaded = await this.unwrapMutation<{revision: string; changeCount: number; saveState: unknown}>(
      raw,
      "fb_revert",
      expectedRevision,
      ["FILTERBLADE_NOT_LOADED", "STATE_CHANGED"],
    );
    if (!isSaveState(loaded.saveState)) throw new Error("STATE_INVALID: revert returned no saveState");
    const afterState = loaded.saveState;
    const afterRevision = revisionOf(afterState);
    const warnings: string[] = [];
    const snapshotContent = contentRevision(snapshot);
    const pageContent = contentRevision(afterState);
    if (snapshotContent != null && pageContent != null && snapshotContent !== pageContent) {
      warnings.push(`revert fixpoint mismatch: snapshot ${snapshotContent}, page ${pageContent}`);
    }
    const result = {
      revision: afterRevision,
      changeCount: loaded.changeCount,
      diff: diffSaveStates(current, afterState),
      warnings,
    };
    await hooks?.checkpoint(result, afterRevision);
    await this.store.writeCurrent(afterState);
    return result;
  }

  private async exportAllInternal(
    input: ExportInput,
    tool: string,
    skipFingerprint: boolean,
    allowOpenOperation = false,
    hooks?: PageOperationHooks<ExportResult>,
  ): Promise<ExportResult> {
    await this.requireWritable(skipFingerprint, allowOpenOperation);
    await hooks?.markSent();
    const source = variantSourceSchema.parse(
      await this.unwrapMutation<VariantSource>(
        await this.bridge.call<VariantSource | BridgeError>("exportVariants", [hooks?.opId], 120_000),
        "fb_export_all",
        "",
        ["FILTERBLADE_NOT_LOADED"],
      ),
    ) as VariantSource;
    if (!isSaveState(source.saveState)) throw new Error("STATE_INVALID: export returned no saveState");
    const result = await exportVariants(this.store.root, source, input);
    await hooks?.checkpoint(result, revisionOf(source.saveState));
    await this.store.writeCurrent(source.saveState);
    await this.store.saveSnapshot(source.saveState, {
      label: "export",
      tool,
      parentRevision: null,
    });
    return result;
  }

  private exportAllSpec(input: ExportInput, idempotencyKey?: string): PageOperationSpec<ExportResult> {
    return {
      input: {
        tool: "fb_export_all",
        requestHash: revisionOf(input),
        expectedRevision: null,
        ...(idempotencyKey == null ? {} : {idempotencyKey}),
      },
      run: (hooks) => this.exportAllInternal(input, "fb_export_all", false, true, hooks),
    };
  }

  async exportAll(input: ExportInput = {}, idempotencyKey?: string): Promise<ExportResult> {
    const spec = this.exportAllSpec(input, idempotencyKey);
    return this.runPageOperation(spec.input, spec.run);
  }

  async verifyExports(input: {outDir?: string; name?: string} = {}): Promise<{
    revision: string;
    outDir: string;
    baseName: string;
    checked: number;
    verified: number;
    missing: number;
    mismatched: number;
    files: Array<{
      strictness: string;
      path: string;
      expectedSha256: string;
      actualSha256: string | null;
      expectedBytes: number;
      actualBytes: number | null;
      exists: boolean;
      matches: boolean;
    }>;
  }> {
    const outDir = assertInsideProject(this.store.root, input.outDir ?? "filters");
    const source = await this.bridge.call<VariantSource | BridgeError>("exportVariants", [null], 120_000);
    if (isBridgeError(source)) throw new Error(errorMessage(source.error));
    if (!isSaveState(source.saveState)) throw new Error("STATE_INVALID: export returned no saveState");
    const saveState = source.saveState as {saveStateContent?: unknown; display_name?: unknown};
    let content: Record<string, unknown> = {};
    if (typeof saveState.saveStateContent === "string") {
      try {
        const parsed = JSON.parse(saveState.saveStateContent) as unknown;
        if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
          content = parsed as Record<string, unknown>;
        }
      } catch {
        content = {};
      }
    }
    let manifest: {baseName?: unknown; files?: Array<{strictness?: unknown; name?: unknown}>} | null = null;
    try {
      manifest = JSON.parse(await readFile(path.join(outDir, "manifest.json"), "utf8")) as {
        baseName?: unknown;
        files?: Array<{strictness?: unknown; name?: unknown}>;
      };
    } catch {
      manifest = null;
    }
    const baseName = manifest && typeof manifest.baseName === "string"
      ? manifest.baseName
      : exportBaseName({
          ...(input.name ? {name: input.name} : {}),
          ...(typeof saveState.display_name === "string" ? {displayName: saveState.display_name} : {}),
          ...(typeof content.filterName === "string" ? {filterName: content.filterName} : {}),
          ...(typeof source.branchName === "string" ? {branchName: source.branchName} : {}),
        });
    const nameByStrictness = new Map<string, string>();
    for (const entry of manifest && Array.isArray(manifest.files) ? manifest.files : []) {
      if (entry && entry.strictness != null && entry.name != null) {
        nameByStrictness.set(String(entry.strictness), String(entry.name));
      }
    }
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const files = [];
    for (const variant of source.files) {
      const strictness = sanitizeFileComponent(String(variant.strictness), `level-${variant.index}`);
      const fileName = nameByStrictness.get(strictness) ??
        `${sanitizeFileComponent(baseName, "filter")}_${variant.index}_${strictness}.filter`;
      const filePath = assertInsideProject(this.store.root, path.join(outDir, fileName));
      let actual: string | null = null;
      try {
        actual = await readFile(filePath, "utf8");
      } catch {
        actual = null;
      }
      const expectedSha256 = sha(variant.text);
      const actualSha256 = actual == null ? null : sha(actual);
      files.push({
        strictness,
        path: filePath,
        expectedSha256,
        actualSha256,
        expectedBytes: Buffer.byteLength(variant.text, "utf8"),
        actualBytes: actual == null ? null : Buffer.byteLength(actual, "utf8"),
        exists: actual != null,
        matches: actualSha256 === expectedSha256,
      });
    }
    const verified = files.filter((file) => file.matches).length;
    const missing = files.filter((file) => !file.exists).length;
    return {
      revision: revisionOf(source.saveState),
      outDir,
      baseName,
      checked: files.length,
      verified,
      missing,
      mismatched: files.length - verified - missing,
      files,
    };
  }

  async validateSaveFile(filePath: string): Promise<{
    path: string;
    valid: boolean;
    error: string | null;
    bytes: number | null;
    filterVersion: string | null;
    gameType: string | null;
    filterName: string | null;
    branchName: string | null;
    changeGroups: number;
    changeCount: number;
    outerKeys: string[];
    contentKeys: string[];
  }> {
    if (!filePath) throw new Error("STATE_PATH_REQUIRED");
    const target = assertInsideProject(this.store.root, filePath);
    const base = {
      path: target,
      bytes: null as number | null,
      filterVersion: null as string | null,
      gameType: null as string | null,
      filterName: null as string | null,
      branchName: null as string | null,
      changeGroups: 0,
      changeCount: 0,
      outerKeys: [] as string[],
      contentKeys: [] as string[],
    };
    let info = null;
    try {
      info = await stat(target);
    } catch {
      return {...base, valid: false, error: "STATE_FILE_NOT_FOUND"};
    }
    try {
      const parsed = await readSaveStateFile(target);
      const content = parsed.content;
      const metaData = content.metaData != null && typeof content.metaData === "object"
        ? (content.metaData as Record<string, unknown>)
        : {};
      const outerMeta = parsed.outer.meta_json_string != null && typeof parsed.outer.meta_json_string === "object"
        ? (parsed.outer.meta_json_string as Record<string, unknown>)
        : {};
      const gameType = metaData.lastGameType ?? outerMeta.lastGameType ?? null;
      return {
        ...base,
        valid: true,
        error: null,
        bytes: info.size,
        filterVersion: saveStateFilterVersion(parsed),
        gameType: gameType == null ? null : String(gameType),
        filterName: content.filterName == null ? null : String(content.filterName),
        branchName: content.branchName == null ? null : String(content.branchName),
        changeGroups: Array.isArray(content.changeGroups) ? content.changeGroups.length : 0,
        changeCount: saveStateChangeCount(parsed),
        outerKeys: Object.keys(parsed.outer),
        contentKeys: Object.keys(content),
      };
    } catch (error) {
      return {
        ...base,
        valid: false,
        error: error instanceof Error ? error.message : String(error),
        bytes: info.size,
      };
    }
  }

  async exportStrictness(
    input: ExportInput & {strictness: string},
    idempotencyKey?: string,
  ): Promise<ExportResult> {
    if (!input.strictness) throw new Error("STRICTNESS_REQUIRED");
    return this.runPageOperation({
      tool: "fb_export_strictness",
      requestHash: revisionOf(input),
      expectedRevision: null,
      revisionObservable: false,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, async (hooks) => {
      await this.requireWritable(false, true);
      await hooks.markSent();
      const source = variantSourceSchema.parse(
        await this.unwrapMutation<VariantSource>(
          await this.bridge.call<VariantSource | BridgeError>("exportVariants", [hooks.opId], 120_000),
          "fb_export_strictness",
          "",
          ["FILTERBLADE_NOT_LOADED"],
        ),
      ) as VariantSource;
      if (!isSaveState(source.saveState)) throw new Error("STATE_INVALID: export returned no saveState");
      const file = source.files.find((variant) => variant.strictness === input.strictness);
      if (!file) {
        throw new KnownNotAppliedError(
          `STRICTNESS_NOT_FOUND: ${input.strictness}; available: ${source.files.map((variant) => variant.strictness).join(", ")}`,
        );
      }
      const result = await exportVariants(this.store.root, {...source, files: [file]}, input);
      await hooks.checkpoint(result, revisionOf(source.saveState));
      await this.store.writeCurrent(source.saveState);
      await this.store.saveSnapshot(source.saveState, {
        label: "export",
        tool: "fb_export_strictness",
        parentRevision: null,
      });
      return result;
    });
  }

  async startExportAll(input: ExportInput = {}, idempotencyKey?: string): Promise<StartedOperation> {
    return this.startPageOperation(this.exportAllSpec(input, idempotencyKey));
  }

  async selfTest(): Promise<SelfTestResult> {
    const release = this.acquireMutation("fb_self_test");
    try {
      return await this.selfTestLocked();
    } finally {
      release();
    }
  }

  private async selfTestLocked(): Promise<SelfTestResult> {
    let outDir: string | null = null;
    let before: unknown = null;
    let hadBeforeState = false;
    let restored = false;
    let goldenCompared = false;
    let shouldRecord = false;
    let expectedHashes: string[] = [];
    let exportedHashes: string[] = [];
    let fingerprintValue = "";
    let result: SelfTestResult | null = null;
    let preSelfTestSnapshotId: string | null = null;
    let goldenRelativePath = GOLDEN_SAVE_STATE;
    const warnings: string[] = [];

    try {
      const check = await this.bridge.selfCheck();
      if (!check.ok) {
        result = {
          ok: false,
          fingerprint: fingerprintValue,
          exportedHashes,
          expectedHashes,
          restored: false,
          reason: `SELF_CHECK_FAILED: ${check.missing.join(", ")}`,
        };
      } else {
        const fingerprint = this.options.fingerprintGate
          ? (await this.options.fingerprintGate.status()).fingerprint
          : await this.bridge.fingerprint();
        fingerprintValue = fingerprint.value;

        const beforeStatus = await this.status();
        before = await this.getState();
        hadBeforeState = isSaveState(before);
        if (hadBeforeState) {
          const pre = await this.store.saveSnapshot(before, {
            label: "pre-self-test",
            tool: "fb_self_test",
            parentRevision: beforeStatus.revision,
          });
          preSelfTestSnapshotId = pre.id;
          // The self-test replaces the user's filter with the golden fixture.
          // Persist a pointer so a crash mid-test can be repaired on startup.
          await this.store.writePendingSelfTest({
            snapshotId: pre.id,
            startedAt: new Date().toISOString(),
          });
        } else {
          warnings.push("pre-test state was empty; the golden fixture remains loaded");
        }

        expectedHashes = await expectedGoldenHashes(this.store.root);
        const fixturesDir = goldenFixturesDir(this.store.root);
        goldenRelativePath = await this.ensureGoldenFixture(fixturesDir);
        const siteStatus = await this.status();
        goldenCompared = true;
        outDir = path.join(this.store.root, ".data", `self-test-${process.pid}-${Date.now()}`);
        // The fixture pins the exact save state under test; the user may have
        // a different filter (and version) loaded when they run the self-test.
        const loaded = await this.loadStateInternal(
          goldenRelativePath,
          siteStatus.revision,
          {allowBaseMismatch: true},
          true,
        );
        if (loaded.warnings.length > 0) {
          warnings.push(...loaded.warnings);
        }
        const exported = await this.exportAllInternal(
          {outDir, name: GOLDEN_BASE_NAME},
          "fb_self_test",
          true,
        );
        const comparison = compareGoldenFiles(exported.files, expectedHashes);
        exportedHashes = comparison.exportedHashes;
        if (!comparison.ok) {
          result = {
            ok: false,
            fingerprint: fingerprint.value,
            exportedHashes,
            expectedHashes: comparison.expectedHashes,
            restored: false,
            reason: "GOLDEN_HASH_MISMATCH",
          };
        } else if (exported.files.length !== expectedHashes.length) {
          result = {
            ok: false,
            fingerprint: fingerprint.value,
            exportedHashes,
            expectedHashes: comparison.expectedHashes,
            restored: false,
            reason: `EXPORT_COUNT_MISMATCH: expected ${expectedHashes.length}, got ${exported.files.length}`,
          };
        } else {
          const editStatus = await this.status();
          await this.editRulesLocked(
            {
              expectedRevision: editStatus.revision,
              edits: [
                {
                  id: "Uniques Tier 1",
                  style: {
                    styleCombo: null,
                    textColor: "rgb(255, 215, 0)",
                    borderColor: "rgb(0, 255, 0)",
                    backgroundColor: "rgb(0, 0, 0)",
                    fontSize: 30,
                  },
                  visibility: "Hide",
                },
              ],
            },
            true,
          );
          const rule = await this.getRule("Uniques Tier 1");
          const editOk =
            rule.style.textColor === "rgb(255, 215, 0)" &&
            rule.style.borderColor === "rgb(0, 255, 0)" &&
            rule.style.backgroundColor === "rgb(0, 0, 0)" &&
            rule.style.fontSize === 30 &&
            rule.showHide === "Hide";
          if (!editOk) {
            result = {
              ok: false,
              fingerprint: fingerprint.value,
              exportedHashes,
              expectedHashes: comparison.expectedHashes,
              restored: false,
              reason: `EDIT_CHECK_FAILED: ${JSON.stringify(rule.style)} showHide=${rule.showHide}`,
            };
          } else {
            shouldRecord = true;
            result = {
              ok: true,
              fingerprint: fingerprint.value,
              exportedHashes,
              expectedHashes: comparison.expectedHashes,
              restored: false,
            };
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = /CDP_|BRIDGE_|DISCONNECTED|TARGET_NOT_FOUND|PAGE_NOT_READY|NOT_INJECTED/.test(message)
        ? `SELF_TEST_REQUIRES_MANUAL: ${message}`
        : `SELF_TEST_FAILED: ${message}`;
      result = {
        ok: false,
        fingerprint: fingerprintValue,
        exportedHashes,
        expectedHashes,
        restored: false,
        reason,
      };
    } finally {
      if (outDir) await rm(outDir, {recursive: true, force: true}).catch(() => undefined);
      if (isSaveState(before)) {
        try {
          const current = await this.getState();
          const currentRevision = isSaveState(current)
            ? revisionOf(current)
            : (await this.status()).revision;
          if (isSaveState(current) && revisionOf(current) !== revisionOf(before)) {
            await this.store.saveSnapshot(current, {
              label: "pre-self-test-restore",
              tool: "fb_self_test",
              parentRevision: currentRevision,
            });
          }
          const raw = await this.bridge.call<{revision: string} | BridgeError>(
            "loadState",
            [JSON.stringify(before), currentRevision],
            120_000,
          );
          unwrap(raw);
          const restoredState = await this.getState();
          restored =
            isSaveState(restoredState) && contentRevision(restoredState) === contentRevision(before);
          if (!restored) {
            warnings.push("restored content does not match the pre-test state");
          } else {
            await this.store.writeCurrent(before);
            await this.store.saveSnapshot(before, {
              label: "post-self-test-restore",
              tool: "fb_self_test",
              parentRevision: null,
            });
            await this.store.clearPendingSelfTest().catch(() => undefined);
          }
        } catch (error) {
          warnings.push(
            `restore failed: ${error instanceof Error ? error.message : String(error)}; pre-test snapshot ${preSelfTestSnapshotId ?? "missing"}`,
          );
        }
      } else {
        try {
          const current = await this.getState();
          const currentRevision = isSaveState(current)
            ? revisionOf(current)
            : (await this.status()).revision;
          await this.loadStateInternal(goldenRelativePath, currentRevision, {}, true);
          const clean = await this.getState();
          const fixture = await readSaveStateFile(path.join(goldenFixturesDir(this.store.root), path.basename(GOLDEN_SAVE_STATE)));
          restored = isSaveState(clean) && contentRevision(clean) === contentRevision(fixture.outer);
          if (restored) {
            warnings.push("pre-test state was empty; left a clean golden state loaded");
          } else {
            warnings.push("could not leave a clean golden state loaded");
          }
        } catch (error) {
          warnings.push(`clean-state restore failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (result == null) {
        result = {
          ok: false,
          fingerprint: fingerprintValue,
          exportedHashes,
          expectedHashes,
          restored: false,
          reason: "SELF_TEST_FAILED: no result",
        };
      }
      if (hadBeforeState && !restored) {
        result = {
          ...result,
          ok: false,
          reason: `SELF_TEST_RESTORE_FAILED: ${warnings.join("; ") || "unknown"}`,
        };
      }
      if (result.ok && shouldRecord && restored) {
        try {
          await recordVerifiedFingerprint(this.store.root, fingerprintValue);
        } catch (error) {
          result = {
            ...result,
            ok: false,
            reason: `VERIFY_RECORD_FAILED: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      result = {
        ...result,
        restored,
        goldenCompared,
        ...(warnings.length > 0 ? {warnings} : {}),
      };
    }

    return result;
  }

  private async ensureGoldenFixture(fixturesDir: string): Promise<string> {
    const name = path.basename(GOLDEN_SAVE_STATE);
    const source = path.join(fixturesDir, name);
    const relative = path.relative(this.store.root, source);
    if (relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return relative;
    }
    // A globally installed package keeps its fixtures outside the user project;
    // copy the state into state/ so loadState's project path guard still holds.
    const target = path.join(this.store.root, "state", "fixtures", name);
    await mkdir(path.dirname(target), {recursive: true});
    await copyFile(source, target);
    return path.relative(this.store.root, target);
  }

  private async snapshotHuman(tool: string, expected: string): Promise<void> {
    const current = await this.getState();
    await this.store.saveSnapshot(current, {
      label: `human@${new Date().toISOString()}`,
      tool,
      parentRevision: expected,
    });
  }

  private async unwrapBridge<T>(value: unknown, tool: string, expected: string): Promise<T> {
    if (isBridgeError(value)) {
      if (value.error.code === "STATE_CHANGED") {
        await this.snapshotHuman(tool, expected).catch(() => undefined);
      }
      throw new Error(errorMessage(value.error));
    }
    return value as T;
  }

  private async unwrapMutation<T>(
    value: unknown,
    tool: string,
    expected: string,
    preApplyCodes: readonly string[],
  ): Promise<T> {
    try {
      return await this.unwrapBridge<T>(value, tool, expected);
    } catch (error) {
      if (isBridgeError(value) && preApplyCodes.includes(value.error.code)) {
        throw new KnownNotAppliedError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    }
  }

  private async ensureRevision(expected: string, tool: string): Promise<void> {
    const live = await this.status();
    if (live.revision === expected) return;
    await this.snapshotHuman(tool, expected);
    throw new Error("STATE_CHANGED");
  }

  async myFiltersList(): Promise<MyFilterSummary[]> {
    const result = myFiltersListSchema.parse(unwrap<{filters: MyFilterSummary[]}>(await this.bridge.call("myFiltersList")));
    return result.filters;
  }

  private async myFiltersGetState(saveStateName: string): Promise<unknown> {
    if (!saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    const found = unwrap<{saveState: unknown}>(
      await this.bridge.call("myFiltersGet", [saveStateName], 60_000),
    );
    if (!isSaveState(found.saveState)) throw new Error("STATE_INVALID: cloud entry has no saveStateContent");
    return found.saveState;
  }

  async diffCloud(saveStateName: string): Promise<{
    saveStateName: string;
    cloudRevision: string;
    liveRevision: string;
    changes: ChangeDiff[];
    textDiff: string;
  }> {
    const cloud = await this.myFiltersGetState(saveStateName);
    const live = await this.getState();
    const changes = diffSaveStates(cloud, live);
    return {
      saveStateName,
      cloudRevision: revisionOf(cloud),
      liveRevision: revisionOf(live),
      changes,
      textDiff: textDiffOfChanges(changes),
    };
  }

  async myFiltersExport(input: {saveStateName: string; path?: string}): Promise<{
    path: string;
    saveStateName: string;
    displayName: string;
    iterationCount: number;
    revision: string;
    bytes: number;
  }> {
    const cloud = await this.myFiltersGetState(input.saveStateName);
    const state = cloud as Record<string, unknown>;
    const safeName = input.saveStateName.replace(/[^a-z0-9_-]+/gi, "_");
    const targetPath = input.path
      ? assertInsideProject(this.store.root, input.path)
      : path.join(this.store.root, "filters", `cloud-${safeName}-${Date.now()}.filterBladeSaveFile`);
    if (path.extname(targetPath).toLowerCase() !== ".filterbladesavefile") {
      throw new Error("STATE_TARGET_INVALID: expected .filterBladeSaveFile");
    }
    await writeSaveStateFile(targetPath, cloud);
    const info = await stat(targetPath);
    return {
      path: targetPath,
      saveStateName: input.saveStateName,
      displayName: String(state.display_name ?? input.saveStateName),
      iterationCount: Number(state.iteration_count) || 0,
      revision: revisionOf(cloud),
      bytes: info.size,
    };
  }

  private myFiltersLoadSpec(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string},
  ): PageOperationSpec<MyFiltersLoadResult> {
    return {
      input: {
        tool: "fb_my_filters_load",
        requestHash: revisionOf({
          saveStateName,
          expectedRevision,
          expectedIterationCount,
          allowBaseMismatch: !!opts.allowBaseMismatch,
        }),
        expectedRevision,
        ...(opts.idempotencyKey == null ? {} : {idempotencyKey: opts.idempotencyKey}),
      },
      run: (hooks) =>
        this.myFiltersLoadInternal(saveStateName, expectedRevision, expectedIterationCount, opts, hooks),
    };
  }

  async myFiltersLoad(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string} = {},
  ): Promise<MyFiltersLoadResult> {
    const spec = this.myFiltersLoadSpec(saveStateName, expectedRevision, expectedIterationCount, opts);
    return this.runPageOperation(spec.input, spec.run);
  }

  async startMyFiltersLoad(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    opts: {allowBaseMismatch?: boolean; idempotencyKey?: string} = {},
  ): Promise<StartedOperation> {
    return this.startPageOperation(
      this.myFiltersLoadSpec(saveStateName, expectedRevision, expectedIterationCount, opts),
    );
  }

  private async myFiltersLoadInternal(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    opts: {allowBaseMismatch?: boolean},
    hooks?: PageOperationHooks<MyFiltersLoadResult>,
  ): Promise<MyFiltersLoadResult> {
    await this.ensureRevision(expectedRevision, "fb_my_filters_load");
    const found = unwrap<{saveState: unknown}>(
      await this.bridge.call("myFiltersGet", [saveStateName], 60_000),
    );
    if (!isSaveState(found.saveState)) throw new Error("STATE_INVALID: cloud entry has no saveStateContent");
    const cloudIteration = Number((found.saveState as {iteration_count?: unknown}).iteration_count);
    if (!Number.isInteger(cloudIteration) || cloudIteration !== expectedIterationCount) {
      throw new Error(`CLOUD_CONFLICT: expected iteration ${expectedIterationCount}, actual ${cloudIteration}`);
    }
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
    await this.rememberMutationBase(pre.revision);
    await hooks?.markSent();

    const loaded = await this.unwrapMutation<{revision: string; changeCount: number; saveState: unknown}>(
      await this.bridge.call(
        "loadState",
        [JSON.stringify(found.saveState), expectedRevision, hooks?.opId],
        120_000,
      ),
      "fb_my_filters_load",
      expectedRevision,
      ["FILTERBLADE_NOT_LOADED", "STATE_CHANGED"],
    );
    if (!isSaveState(loaded.saveState)) throw new Error("STATE_INVALID: cloud load returned no saveState");
    const afterRevision = revisionOf(loaded.saveState);
    if (loaded.revision !== afterRevision) {
      warnings.push(`bridge revision mismatch: reported ${loaded.revision}, computed ${afterRevision}`);
    }
    const fileContent = contentRevision(parsed.outer);
    const pageContent = contentRevision(loaded.saveState);
    if (fileContent != null && pageContent != null && fileContent !== pageContent) {
      warnings.push(`load fixpoint mismatch: cloud ${fileContent}, page ${pageContent}`);
    }
    if (loaded.changeCount < before.changeCount) {
      warnings.push(`dropped changes: before ${before.changeCount}, after ${loaded.changeCount}`);
    }
    const result = {
      revision: afterRevision,
      changeCount: loaded.changeCount,
      iterationCount: cloudIteration,
      warnings,
    };
    await hooks?.checkpoint(result, afterRevision);
    await this.store.writeCurrent(loaded.saveState);
    return result;
  }

  async myFiltersSave(
    input: MyFiltersSaveInput,
    idempotencyKey?: string,
  ): Promise<MyFiltersSaveResult> {
    return this.runPageOperation({
      tool: "fb_my_filters_save",
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      revisionObservable: false,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, (hooks) => this.myFiltersSaveInternal(input, hooks));
  }

  private async myFiltersSaveInternal(
    input: MyFiltersSaveInput,
    hooks?: PageOperationHooks<MyFiltersSaveResult>,
  ): Promise<MyFiltersSaveResult> {
    if (input.mode === "update" && input.expectedIterationCount == null) {
      throw new Error("EXPECTED_ITERATION_COUNT_REQUIRED");
    }
    await this.ensureRevision(input.expectedRevision, "fb_my_filters_save");
    const current = await this.getState();
    await this.store.saveSnapshot(current, {
      label: "pre-cloud-save",
      tool: "fb_my_filters_save",
      parentRevision: input.expectedRevision,
    });
    await hooks?.markSent();
    const raw = await this.bridge.call("myFiltersSave", [input, hooks?.opId], 120_000);
    const result = myFiltersSaveSchema.parse(
      await this.unwrapMutation<MyFiltersSaveResult>(
        raw,
        "fb_my_filters_save",
        input.expectedRevision,
        [
          "FILTERBLADE_NOT_LOADED",
          "NOT_LOGGED_IN",
          "STATE_CHANGED",
          "MY_FILTERS_NOT_FOUND",
          "MY_FILTERS_REQUEST_FAILED",
          "CLOUD_CONFLICT",
        ],
      ),
    );
    const warnings: string[] = [];
    try {
      await this.store.saveSnapshot(current, {
        label: "cloud-save",
        tool: "fb_my_filters_save",
        parentRevision: input.expectedRevision,
      });
    } catch (error) {
      warnings.push(`post-save snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const final = warnings.length > 0 ? {...result, warnings} : result;
    await hooks?.checkpoint(final, final.revision);
    return final;
  }

  async myFiltersRename(
    saveStateName: string,
    newName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    idempotencyKey?: string,
  ): Promise<MyFiltersRenameResult> {
    if (!saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    if (!newName) throw new Error("NAME_REQUIRED");
    return this.runPageOperation({
      tool: "fb_my_filters_rename",
      requestHash: revisionOf({saveStateName, newName, expectedRevision, expectedIterationCount}),
      expectedRevision,
      revisionObservable: false,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, async (hooks) => {
      await this.ensureRevision(expectedRevision, "fb_my_filters_rename");
      const current = await this.getState();
      await this.store.saveSnapshot(current, {
        label: "pre-cloud-rename",
        tool: "fb_my_filters_rename",
        parentRevision: expectedRevision,
      });
      await hooks.markSent();
      const raw = await this.bridge.call<MyFiltersRenameResult | BridgeError>(
        "myFiltersRename",
        [saveStateName, newName, expectedIterationCount],
        120_000,
      );
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const result = myFiltersRenameSchema.parse(raw);
      await hooks.checkpoint(result, expectedRevision);
      return result;
    });
  }

  async myFiltersSetMetadata(input: {
    saveStateName: string;
    description?: string | null;
    tags?: number[];
    icon?: string | null;
    autoUpdate?: string | null;
    expectedIterationCount: number;
    confirm: string;
  }): Promise<{
    saveStateName: string;
    displayName: string;
    description: string | null;
    tags: number[];
    icon: string | null;
    autoUpdate: string | null;
    iterationCount: number;
  }> {
    if (!input.saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    if (input.confirm !== "SAVE") throw new Error("CONFIRM_REQUIRED: expected SAVE");
    const meta: Record<string, unknown> = {};
    if (input.description !== undefined) meta.description = input.description;
    if (input.tags !== undefined) meta.tags = input.tags;
    if (input.icon !== undefined) meta.icon = input.icon;
    if (input.autoUpdate !== undefined) meta.autoUpdate = input.autoUpdate;
    if (Object.keys(meta).length === 0) throw new Error("METADATA_REQUIRED");
    const raw = await this.bridge.call<
      | {
          saveStateName: string;
          displayName: string;
          description: string | null;
          tags: number[];
          icon: string | null;
          autoUpdate: string | null;
          iterationCount: number;
        }
      | BridgeError
    >("myFiltersSetMetadata", [input.saveStateName, meta, input.expectedIterationCount, input.confirm], 120_000);
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return raw;
  }

  async myFiltersPrune(input: {
    namePrefix?: string;
    olderThanDays?: number;
    keep?: number;
    includePublic?: boolean;
    confirm?: string;
    dryRun?: boolean;
  }): Promise<{
    candidates: Array<{saveStateName: string; displayName: string; iterationCount: number; dateModified: number}>;
    deleted: string[];
    backups: string[];
    errors: Array<{saveStateName: string; error: string}>;
    dryRun: boolean;
  }> {
    if (!input.dryRun && input.confirm !== "PRUNE") throw new Error("CONFIRM_REQUIRED: expected PRUNE");
    const list = await this.myFiltersList();
    const prefix = input.namePrefix == null ? "" : String(input.namePrefix);
    const cutoff = input.olderThanDays == null ? null : Date.now() - Math.max(0, input.olderThanDays) * 86400_000;
    const keep = Math.max(0, Math.trunc(input.keep ?? 0));
    const matching = list
      .filter((filter) => (input.includePublic ? true : !filter.isPublic))
      .filter((filter) => prefix.length === 0 || filter.displayName.startsWith(prefix))
      .filter((filter) => cutoff == null || filter.dateModified <= cutoff)
      .sort((left, right) => (right.dateModified || 0) - (left.dateModified || 0));
    const candidates = matching.slice(keep).map((filter) => ({
      saveStateName: filter.saveStateName,
      displayName: filter.displayName,
      iterationCount: filter.iterationCount,
      dateModified: filter.dateModified,
    }));
    if (input.dryRun) {
      return {candidates, deleted: [], backups: [], errors: [], dryRun: true};
    }
    const deleted: string[] = [];
    const backups: string[] = [];
    const errors: Array<{saveStateName: string; error: string}> = [];
    for (const candidate of candidates) {
      try {
        const current = await this.status();
        const result = await this.myFiltersDelete(
          candidate.saveStateName,
          current.revision,
          candidate.iterationCount,
          "DELETE",
        );
        deleted.push(candidate.saveStateName);
        backups.push(result.backupPath);
      } catch (error) {
        errors.push({
          saveStateName: candidate.saveStateName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {candidates, deleted, backups, errors, dryRun: false};
  }

  async myFiltersSharing(saveStateName: string): Promise<MyFiltersSharingResult> {
    if (!saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    const raw = await this.bridge.call<MyFiltersSharingResult | BridgeError>(
      "myFiltersSharing",
      [saveStateName],
      60_000,
    );
    if (isBridgeError(raw)) throw new Error(errorMessage(raw.error));
    return myFiltersSharingSchema.parse(raw);
  }

  async myFiltersSetPublic(input: MyFiltersSetPublicInput): Promise<MyFiltersSetPublicResult> {
    if (!input.saveStateName) throw new Error("SAVE_STATE_NAME_REQUIRED");
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    const required = input.isPublic ? "PUBLISH" : "UNPUBLISH";
    if (input.confirm !== required) throw new Error(`CONFIRM_REQUIRED: expected ${required}`);
    return this.runPageOperation({
      tool: "fb_my_filters_set_public",
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      revisionObservable: false,
    }, async (hooks) => {
      await this.ensureRevision(input.expectedRevision, "fb_my_filters_set_public");
      const current = await this.getState();
      await this.store.saveSnapshot(current, {
        label: "pre-cloud-publish",
        tool: "fb_my_filters_set_public",
        parentRevision: input.expectedRevision,
      });
      await hooks.markSent();
      const raw = await this.bridge.call<MyFiltersSetPublicResult | BridgeError>(
        "myFiltersSetPublic",
        [input.saveStateName, input.isPublic, input.expectedIterationCount, input.confirm],
        120_000,
      );
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const result = myFiltersSetPublicSchema.parse(raw);
      await hooks.checkpoint(result, input.expectedRevision);
      return result;
    });
  }

  async myFiltersDuplicate(
    input: MyFiltersDuplicateInput,
    idempotencyKey?: string,
  ): Promise<MyFiltersDuplicateResult> {
    if (!input.name) throw new Error("NAME_REQUIRED");
    if (!input.expectedRevision) throw new Error("EXPECTED_REVISION_REQUIRED");
    if (input.confirm !== "DUPLICATE") throw new Error("CONFIRM_REQUIRED: expected DUPLICATE");
    return this.runPageOperation({
      tool: "fb_my_filters_duplicate",
      requestHash: revisionOf(input),
      expectedRevision: input.expectedRevision,
      revisionObservable: false,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, async (hooks) => {
      await this.ensureRevision(input.expectedRevision, "fb_my_filters_duplicate");
      const current = await this.getState();
      await this.store.saveSnapshot(current, {
        label: "pre-cloud-duplicate",
        tool: "fb_my_filters_duplicate",
        parentRevision: input.expectedRevision,
      });
      await hooks.markSent();
      const raw = await this.bridge.call<MyFiltersDuplicateResult | BridgeError>(
        "myFiltersDuplicate",
        [input, hooks.opId],
        120_000,
      );
      if (isBridgeError(raw)) {
        const message = errorMessage(raw.error);
        if (isKnownNotApplied(raw.error)) throw new KnownNotAppliedError(message);
        throw new Error(message);
      }
      const result = myFiltersDuplicateSchema.parse(raw);
      await hooks.checkpoint(result, input.expectedRevision);
      return result;
    });
  }

  async myFiltersDelete(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    confirm: "DELETE",
    idempotencyKey?: string,
  ): Promise<MyFiltersDeleteResult> {
    if (confirm !== "DELETE") throw new Error("CONFIRM_REQUIRED");
    return this.runPageOperation({
      tool: "fb_my_filters_delete",
      requestHash: revisionOf({saveStateName, expectedRevision, expectedIterationCount}),
      expectedRevision,
      revisionObservable: false,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, (hooks) => this.myFiltersDeleteInternal(saveStateName, expectedRevision, expectedIterationCount, hooks));
  }

  private async myFiltersDeleteInternal(
    saveStateName: string,
    expectedRevision: string,
    expectedIterationCount: number,
    hooks?: PageOperationHooks<MyFiltersDeleteResult>,
  ): Promise<MyFiltersDeleteResult> {
    await this.ensureRevision(expectedRevision, "fb_my_filters_delete");
    const list = await this.myFiltersList();
    const found = list.find((filter) => filter.saveStateName === saveStateName);
    if (!found) throw new Error(`MY_FILTERS_NOT_FOUND: ${saveStateName}`);
    if (found.iterationCount !== expectedIterationCount) {
      throw new Error(`CLOUD_CONFLICT: expected iteration ${expectedIterationCount}, actual ${found.iterationCount}`);
    }

    const cloud = unwrap<{saveState: unknown}>(
      await this.bridge.call("myFiltersGet", [saveStateName], 60_000),
    );
    const safeName = saveStateName.replace(/[^a-z0-9_-]+/gi, "_");
    const backupPath = `${this.store.root}/state/snapshots/cloud-${safeName}-${Date.now()}.filterBladeSaveFile`;
    await writeSaveStateFile(backupPath, cloud.saveState);

    await hooks?.markSent();
    await this.unwrapMutation<{ok: true}>(
      await this.bridge.call(
        "myFiltersDelete",
        [saveStateName, expectedIterationCount, "DELETE", hooks?.opId],
        60_000,
      ),
      "fb_my_filters_delete",
      expectedRevision,
      [
        "FILTERBLADE_NOT_LOADED",
        "NOT_LOGGED_IN",
        "CONFIRM_REQUIRED",
        "MY_FILTERS_NOT_FOUND",
        "MY_FILTERS_REQUEST_FAILED",
        "CLOUD_CONFLICT",
      ],
    );
    const after = await this.myFiltersList();
    if (after.some((filter) => filter.saveStateName === saveStateName)) {
      throw new Error("MY_FILTERS_DELETE_FAILED: filter still present after delete");
    }
    return {deleted: true, backupPath};
  }

  async setStrictness(
    level: string,
    expectedRevision: string,
    idempotencyKey?: string,
  ): Promise<{strictness: string; levels: string[]; warning: string}> {
    return this.runPageOperation({
      tool: "fb_set_strictness",
      requestHash: revisionOf({level, expectedRevision}),
      expectedRevision,
      ...(idempotencyKey == null ? {} : {idempotencyKey}),
    }, (hooks) => this.setStrictnessInternal(level, expectedRevision, hooks));
  }

  private async setStrictnessInternal(
    level: string,
    expectedRevision: string,
    hooks?: PageOperationHooks<{strictness: string; levels: string[]; warning: string}>,
  ): Promise<{strictness: string; levels: string[]; warning: string}> {
    await this.ensureRevision(expectedRevision, "fb_set_strictness");
    await hooks?.markSent();
    const raw = await this.bridge.call<{ok: true; strictness: string; levels: string[]; revision?: string}>(
      "setStrictness",
      [level, hooks?.opId],
      30_000,
    );
    const result = await this.unwrapMutation<{ok: true; strictness: string; levels: string[]; revision?: string}>(
      raw,
      "fb_set_strictness",
      "",
      ["STRICTNESS_NOT_FOUND"],
    );
    const value = {
      strictness: level,
      levels: result.levels,
      warning: "This changes the working strictness; fb_save_state will persist it, fb_export_all restores the original.",
    };
    if (typeof result.revision === "string") await hooks?.checkpoint(value, result.revision);
    return value;
  }
}
