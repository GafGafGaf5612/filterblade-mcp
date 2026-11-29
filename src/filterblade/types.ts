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
  baseStyle: RuleStyle;
  delta: Array<{property: string; value: unknown}>;
};

export type ListRulesFilter = {
  query?: string;
  type?: string;
  tier?: string;
  activeOnly?: boolean;
  hasDelta?: boolean;
  cursor?: string;
  limit?: number;
};

export type EditOp = {
  id: string;
  style?: Partial<{
    textColor: string;
    borderColor: string;
    backgroundColor: string;
    fontSize: number;
  }>;
  visibility?: "Show" | "Hide" | "Disable";
};

export type EditRulesInput = {
  expectedRevision: string;
  dryRun?: boolean;
  allowInactive?: boolean;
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
};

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
};
