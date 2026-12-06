export type RuleStyle = {
  textColor: string | null;
  borderColor: string | null;
  backgroundColor: string | null;
  fontSize: number | null;
};

export type RuleSummary = {
  id: string;
  itemTag: string;
  entryId: number;
  name: string;
  type: string;
  tier: string;
  showHide: "Show" | "Hide" | "Disable";
  activeAtCurrentStrictness: boolean;
  inactiveReason: string | null;
  hasDelta: boolean;
  style: RuleStyle;
};

export type RuleDetails = RuleSummary & {
  conditions: Array<{ident: string; operator: string; value: unknown}>;
  raw: string;
};

export type ListRulesFilter = {
  query?: string;
  type?: string;
  tier?: string;
  section?: string;
  activeOnly?: boolean;
  hasDelta?: boolean;
  cursor?: string;
  limit?: number;
};

export type SoundIdent = "PlayAlertSound" | "PlayAlertSoundPositional" | "CustomAlertSound" | "CommunitySound";

export type RuleSound = {
  ident: SoundIdent;
  id: string | number;
  volume: number;
};

export type RuleEffect = {
  color: string;
  temp?: boolean;
};

export type RuleMinimap = {
  size: number;
  color: string;
  shape: string;
};

export type EditStyle = {
  textColor?: string | null;
  borderColor?: string | null;
  backgroundColor?: string | null;
  fontSize?: number | null;
  sound?: RuleSound | null;
  effect?: RuleEffect | null;
  minimap?: RuleMinimap | null;
  disableDropSound?: boolean | null;
  styleCombo?: string | null;
};

export type EditOp = {
  id?: string;
  entryId?: string | number;
  style?: EditStyle;
  visibility?: "Show" | "Hide" | "Disable";
};

export type EditRulesInput = {
  expectedRevision: string;
  dryRun?: boolean;
  allowInactive?: boolean;
  idempotencyKey?: string;
  edits: EditOp[];
};

export type ChangeDiff = {
  ruleId: string;
  property: string;
  identifier?: string;
  from: unknown;
  to: unknown;
};

export type EditResult = {
  revision: string;
  changes: ChangeDiff[];
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type BulkRuleTarget = {
  /** Catalog rule tier, for example "t1". */
  tier?: string | undefined;
  /** Catalog rule type, for example "Unique". */
  type?: string | undefined;
  /** Name/item-tag substring for catalog rules, or name/entryId substring for custom rules. */
  query?: string | undefined;
  /** Custom-rule section name or waypoint id. Cannot be combined with tier/type. */
  section?: string | undefined;
  /** Explicit targets; cannot be combined with the other selectors. */
  entryIds?: Array<string | number> | undefined;
  includeInactive?: boolean | undefined;
  /** Maximum number of matched rules; default 100, hard cap 500. */
  limit?: number | undefined;
};

export type BulkEditRulesInput = {
  expectedRevision: string;
  target: BulkRuleTarget;
  style?: EditStyle;
  visibility?: "Show" | "Hide" | "Disable";
  /** Add `styleCombo: null` to every edit so individual style fields apply to combo-subscribed rules. */
  detachStyleCombos?: boolean;
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type BulkEditCustomRulesInput = {
  expectedRevision: string;
  target: Omit<BulkRuleTarget, "tier" | "type">;
  condition: BulkConditionOp;
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type EntryKind =
  | "catalog"
  | "custom"
  | "tier"
  | "section"
  | "filler"
  | "comment"
  | "unknown";

export type EntrySound = {ident: string; id: string; volume: number};
export type EntryEffect = {color: string; temp: boolean};
export type EntryMinimap = {size: number; color: string; shape: string};

export type EntrySummary = {
  entryId: string;
  name: string;
  kind: EntryKind;
  conditional: boolean;
  active: boolean;
  priority: number | string | null;
  section: string | null;
  itemTag: string;
  type: string;
  tier: string;
  hasDelta: boolean;
  inactiveReason: string | null;
  capabilities: string[];
  showHide: string | null;
  style: RuleStyle;
  styleCombo: string | null;
  sound: EntrySound | null;
  effect: EntryEffect | null;
  minimap: EntryMinimap | null;
  disableDropSound: boolean | null;
  order: number;
};

export type EntryCondition = {
  ident: string;
  operator: unknown;
  value: unknown;
  lineIndex?: number;
  identIndex?: number;
  kind?: CustomRuleConditionKind;
};

export type EntryDetails = EntrySummary & {
  revision: string;
  conditions: EntryCondition[];
  raw: string;
};

export type CustomRuleConditionKind = "condition" | "action" | "style" | "metadata" | "unknown";

export type CustomRuleCondition = {
  ident: string;
  lineIndex: number;
  identIndex: number;
  kind: CustomRuleConditionKind;
  operator: unknown;
  value: unknown;
};

export type CustomRuleSummary = EntrySummary & {
  frozen: boolean;
  builderName: string | null;
  tierListGroup: string | number | null;
  targetWaypoint: string | null;
  targetSection: string | null;
  conditionCount: number;
};

export type CustomRuleDetails = CustomRuleSummary & {
  revision: string;
  conditions: CustomRuleCondition[];
  actions: CustomRuleCondition[];
  raw: string;
};

export type CustomRuleConditionOperator = string | [string, number];

export type CustomRuleOp =
  | {entryId?: never; op: "add"; templateBuilderName?: string; templateEntryId?: string; newEntryId?: string; name?: string; targetWaypoint?: string; priority?: number}
  | {entryId: string | number; op: "clone"; newEntryId?: string; name: string; targetWaypoint?: string; priority?: number}
  | {entryId: string | number; op: "remove"}
  | {entryId: string | number; op: "rename"; name: string}
  | {entryId: string | number; op: "setTarget"; waypointId: string}
  | {entryId: string | number; op: "setPriority"; priority: number}
  | {
      entryId: string | number;
      op: "setCondition";
      ident: string;
      operator?: CustomRuleConditionOperator;
      value: unknown;
      identIndex?: number;
      lineIndex?: number;
    }
  | {
      entryId: string | number;
      op: "removeCondition";
      ident: string;
      identIndex?: number;
      lineIndex?: number;
    };

export type BulkConditionOp =
  | {
      op: "setCondition";
      ident: string;
      operator?: CustomRuleConditionOperator | undefined;
      value: unknown;
      identIndex?: number | undefined;
      lineIndex?: number | undefined;
    }
  | {
      op: "removeCondition";
      ident: string;
      identIndex?: number | undefined;
      lineIndex?: number | undefined;
    }
  | {op: "setTarget"; waypointId: string}
  | {op: "setPriority"; priority: number};

export type CustomRuleChange = {
  entryId: string;
  property: "add" | "clone" | "remove" | "name" | "target" | "priority" | "condition";
  ident?: string;
  identIndex?: number;
  from: unknown;
  to: unknown;
};

export type CustomRuleEditInput = {
  expectedRevision: string;
  dryRun?: boolean;
  allowInactive?: boolean;
  idempotencyKey?: string;
  ops: CustomRuleOp[];
};

export type CustomRuleEditResult = {
  revision: string;
  changes: CustomRuleChange[];
  createdEntryId?: string | null;
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type TierStructureOp =
  | {op: "addTier"; name?: string; builderName?: string}
  | {op: "renameTier"; entryId: string | number; name: string}
  | {
      op: "removeTier";
      entryId: string | number;
      mode?: "reject" | "move" | undefined;
      moveToEntryId?: string | number | undefined;
      moveToTier?: string | undefined;
    }
  | {op: "reorderTiers"; order: Array<string | number>; builderName?: string | undefined};

export type TierStructureChange = {
  entryId: string;
  property: "addTier" | "renameTier" | "removeTier" | "reorderTiers";
  from: unknown;
  to: unknown;
};

export type TierStructureEditInput = {
  tierListId: string | number;
  expectedRevision: string;
  dryRun?: boolean;
  idempotencyKey?: string;
  ops: TierStructureOp[];
};

export type TierStructureEditResult = {
  revision: string;
  changes: TierStructureChange[];
  createdEntryId?: string | null;
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type CustomRulesResult = {
  revision: string;
  rules: CustomRuleSummary[];
};

export type SectionSummary = {
  id: string;
  name: string;
  shortName: string;
  internalOrder: number | null;
  entryId: string | null;
  tags: string[] | null;
  capabilities: Array<"read">;
};

export type SectionsResult = {
  revision: string;
  sections: SectionSummary[];
  orphans: SectionSummary[];
};

export type ListEntriesFilter = {
  kind?: EntryKind | "all";
  query?: string;
  section?: string;
  activeOnly?: boolean;
  hasDelta?: boolean;
  hasSound?: boolean;
  hasEffect?: boolean;
  hasMinimap?: boolean;
  disableDropSound?: boolean;
  styleCombo?: string;
  hasStyleCombo?: boolean;
  cursor?: string;
  limit?: number;
};

export type ListEntriesResult = {
  revision: string;
  total: number;
  entries: EntrySummary[];
  nextCursor: string | null;
};

export type AppearanceOptions = {
  revision: string;
  soundTypes: Array<{ident: string; name: string}>;
  sounds: Array<{id: string; name: string}>;
  communitySounds: string[];
  effectColors: string[];
  minimap: {
    sizes: Array<{value: number; label: string}>;
    colors: string[];
    shapes: string[];
  };
  styleCombos: Array<{
    id: string;
    category: string | null;
    name: string | null;
    description: string | null;
  }>;
};

export type TierListSummary = {
  tierListId: string;
  label: string;
  entryCount: number;
  tierCount: number;
  tiers: string[];
  groups: string[];
  types: string[];
  builders: string[];
  lockedCount: number;
};

export type TierListEntry = {
  index: number;
  entryId: string;
  name: string;
  tier: string;
  type: string;
  group: string | null;
  active: boolean;
  showHide: string | null;
  styleCombo: string | null;
  baseTypes: string[];
  lockedBaseTypes: string[];
};

export type TierListDetails = TierListSummary & {
  revision: string;
  lockedItems: string[];
  entries: TierListEntry[];
};

export type TierListListResult = {
  revision: string;
  tierLists: TierListSummary[];
};

export type BtmSummary = {
  btmName: string;
  version: string;
  tierCount: number | null;
  catchall: boolean | null;
  changeCount: number;
  lockedCount: number;
  layerId: string | null;
  layerVersion: number | null;
};

export type BtmChange = {
  baseType: string;
  tier: number;
  mode: number;
  locked: boolean;
};

export type BtmDetails = BtmSummary & {
  revision: string;
  changes: BtmChange[];
  tiers: Array<{tier: number; baseTypes: string[]}>;
  lockedBaseTypes: string[];
  unknownBaseTypes: string[];
  totalTiers: number | null;
  catchallTier: number | null;
  acceptedBaseTypeCount: number;
  assignedBaseTypeCount: number;
  unassignedBaseTypes: string[];
  assignments?: Array<{baseType: string; tier: number; entryIds: string[]; locked: boolean}>;
};

export type BtmListResult = {
  revision: string;
  btms: BtmSummary[];
};

export type BtmEditOp =
  | {op: "set"; baseType: string; tier: number; mode?: 0 | 2 | undefined}
  | {op: "add"; baseType: string; tier: number; mode?: 0 | 2 | undefined}
  | {op: "remove"; baseType: string}
  | {op: "clear"; baseType: string};

export type BtmEditInput = {
  expectedRevision: string;
  btmName: string;
  ops: BtmEditOp[];
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type BtmEditChange = {
  baseType: string;
  from: {tier: number; mode: number};
  to: {tier: number; mode: number};
};

export type BtmEditResult = {
  revision: string;
  changes: BtmEditChange[];
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type BtmLayerOp = "reset" | "lockAll" | "unlockAll";

export type BtmLayerEditInput = {
  expectedRevision: string;
  btmName: string;
  op: BtmLayerOp;
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type BtmLayerEditChange = {
  op: BtmLayerOp;
  btmName: string;
  changeCount: number;
  lockedCount: number;
};

export type BtmLayerEditResult = {
  revision: string;
  change: BtmLayerEditChange;
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type TierListEditOp =
  | {
      op: "move" | "add";
      items: string[];
      targetTier?: string | undefined;
      targetEntryId?: string | number | undefined;
    }
  | {op: "remove"; items: string[]}
  | {op: "lock"; items: string[]; locked: boolean};

export type TierListEditInput = {
  expectedRevision: string;
  tierListId: string | number;
  ops: TierListEditOp[];
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type TierListPlacement = {
  entryId: string;
  tier: string;
  locked: boolean;
};

export type TierListEditChange = {
  baseType: string;
  from: TierListPlacement | null;
  to: TierListPlacement | null;
};

export type TierListEditResult = {
  revision: string;
  changes: TierListEditChange[];
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};

export type ThemeSummary = {
  name: string;
  description: string;
  current: boolean;
};

export type ThemeListResult = {
  revision: string;
  baseFilter: string;
  baseFilterDisplayName: string;
  currentTheme: string;
  themes: ThemeSummary[];
  themeEditCount: number;
};

export type SetThemeInput = {
  expectedRevision: string;
  theme: string;
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type SetThemeResult = {
  revision: string;
  previousTheme: string;
  theme: string;
  changes: ChangeDiff[];
  dryRun: boolean;
  operationId: string;
};

export type FilterBaseSummary = {
  name: string;
  displayName: string;
  type: string;
  current: boolean;
  strictnessLevels: string[];
  themes: string[];
};

export type FilterBasesResult = {
  revision: string;
  baseFilter: string;
  strictness: string;
  theme: string;
  bases: FilterBaseSummary[];
};

export type CreateFilterInput = {
  expectedRevision: string;
  baseFilter: string;
  strictness?: string;
  theme?: string;
  dryRun?: boolean;
  confirm?: string;
};

export type CreateFilterResult = {
  revision: string;
  dryRun: boolean;
  baseFilter: string;
  baseFilterDisplayName: string;
  strictness: string;
  theme: string;
  changeCount: number;
  previous: {
    baseFilter: string;
    strictness: string;
    theme: string;
    revision: string;
  };
};

export type SimulateInput = {
  count?: number | undefined;
  seed?: number | undefined;
  areaLevel?: number | undefined;
  expensiveMode?: boolean | undefined;
  bonusModifiers?: string[] | undefined;
  sections?: string[] | undefined;
  includeText?: boolean | undefined;
  includeContinueMatches?: boolean | undefined;
  limit?: number | undefined;
  expectedRevision?: string | undefined;
};

export type SimulatedRuleMatch = {
  entryId: string;
  name: string | null;
  nameSource: "displayName" | "typeTags";
  typeTags: string[];
  tierType: string | null;
  tier: string | null;
  strictnessGroup: string | null;
  priorityIndex: number | null;
  isHideLayer: boolean;
  isCatchAll: boolean;
  rawText?: string | null;
  style: Record<string, unknown>;
};

export type SimulatedItem = {
  class: string | null;
  baseType: string | null;
  rarity: string | null;
  stackSize: number | string | null;
  itemLevel: number | null;
  areaLevel: number | null;
  dropLevel: string | number | null;
  quality: number | string | null;
  corrupted: string | boolean | null;
  identified: string | boolean | null;
  sockets: number | string | null;
  hasExplicitMod: unknown;
  matched: SimulatedRuleMatch | null;
  continueMatches: SimulatedRuleMatch[];
};

export type SimulateResult = {
  revision: string;
  seed: number | null;
  areaLevel: number;
  expensiveMode: boolean;
  sections: string[];
  bonusModifiers: string[];
  counts: {
    rolls: number;
    nullRolls: number;
    visible: number;
    hidden: number;
    hideLayer: number;
    catchAll: number;
  };
  warnings: string[];
  total: number;
  returned: number;
  truncated: boolean;
  items: SimulatedItem[];
};

export type EntryMatch = Pick<EntrySummary, "entryId" | "name" | "kind" | "section" | "conditional"> & {
  match: "exact" | "caseInsensitive" | "substring";
};

export type ResolveEntryResult = {
  query: string;
  ambiguous: boolean;
  matches: EntryMatch[];
};

import type {OperationPhase} from "../state/operationJournal.js";

export type Status = {
  browser: "running" | "attached";
  port: number;
  profile: string;
  loggedIn: boolean;
  userName: string | null;
  filterName: string;
  strictness: string;
  savedStrictness: string;
  style: string;
  changeCount: number;
  saveLoaded: boolean;
  customizerLoaded: boolean;
  customRuleCount: number;
  sectionCount: number;
  revision: string;
  savedRevision: string | null;
  unsavedChanges: boolean;
  appVersion: string;
  filterVersion: string;
  optionFileVersion: string;
  fingerprint: string;
  verified: boolean;
  multipleTabs: boolean;
  locatorStrategy: string;
  atRiskRules: string[];
  pendingOperation: {
    opId: string;
    tool: string;
    phase: OperationPhase;
    startedAt: string;
    preRevision: string;
    preSnapshotId: string | null;
    postRevision: string | null;
    currentRevision: string | null;
    inProgress: boolean;
  } | null;
  recoveryRequired: boolean;
  operationError: string | null;
};

export type LintSeverity = "error" | "warning" | "info";

export type LintIssue = {
  severity: LintSeverity;
  code:
    | "NO_RULES"
    | "UNREACHABLE_RULE"
    | "SHADOWED_RULE"
    | "DUPLICATE_RULE"
    | "DUPLICATE_CONDITION"
    | "DUPLICATE_ACTION"
    | "DUPLICATE_BASE_TYPE"
    | "CONDITION_LIMIT"
    | "CONDITION_LINE_LIMIT"
    | "LOW_CONTRAST"
    | "DUPLICATE_STYLE"
    | "TIER_LIST_DUPLICATE_BASE"
    | "BTM_MULTI_TIER"
    | "INVALID_STYLE_COMBO"
    | "MISSING_CUSTOM_SOUND"
    | "EMPTY_BASE_TYPE_LIST"
    | "LINE_TOO_LONG";
  message: string;
  entryId: string | number;
  ruleName: string;
  order: number;
  ruleId?: string | undefined;
  property?: string | undefined;
  line?: number | undefined;
  length?: number | undefined;
  firstEntryId?: string | number | undefined;
  contrast?: number | undefined;
  textColor?: string | undefined;
  backgroundColor?: string | undefined;
  count?: number | undefined;
  entryIds?: Array<string | number> | undefined;
  baseType?: string | undefined;
  tierListIds?: string[] | undefined;
  btmNames?: string[] | undefined;
  conditions?: Array<{
    ident: string;
    kind: string;
    operator?: unknown;
    value?: unknown;
  }> | undefined;
};

export type LintResult = {
  revision: string;
  ok: boolean;
  ruleCount: number;
  issues: LintIssue[];
  summary: Record<LintSeverity, number>;
  truncated: boolean;
};
