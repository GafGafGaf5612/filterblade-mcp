import {z} from "zod";
import type {Bridge} from "./bridge.js";
import type {
  BtmDetails,
  BtmListResult,
  TierListDetails,
  TierListListResult,
} from "./types.js";

const revisionSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const tierListSummarySchema = z.object({
  tierListId: z.string(),
  label: z.string(),
  entryCount: z.number().int().nonnegative(),
  tierCount: z.number().int().nonnegative(),
  tiers: z.array(z.string()),
  groups: z.array(z.string()),
  types: z.array(z.string()),
  builders: z.array(z.string()),
  lockedCount: z.number().int().nonnegative(),
});

const tierListEntrySchema = z.object({
  index: z.number().int().nonnegative(),
  entryId: z.string(),
  name: z.string(),
  tier: z.string(),
  type: z.string(),
  group: z.string().nullable(),
  active: z.boolean(),
  showHide: z.string().nullable(),
  styleCombo: z.string().nullable(),
  baseTypes: z.array(z.string()),
  lockedBaseTypes: z.array(z.string()),
});

const tierListDetailsSchema = tierListSummarySchema.extend({
  revision: revisionSchema,
  lockedItems: z.array(z.string()),
  entries: z.array(tierListEntrySchema),
});

const listTierListsSchema = z.object({
  revision: revisionSchema,
  tierLists: z.array(tierListSummarySchema),
});

const btmSummarySchema = z.object({
  btmName: z.string(),
  version: z.string(),
  tierCount: z.number().int().nonnegative().nullable(),
  catchall: z.boolean().nullable(),
  changeCount: z.number().int().nonnegative(),
  lockedCount: z.number().int().nonnegative(),
  layerId: z.string().nullable(),
  layerVersion: z.number().int().nullable(),
});

const btmChangeSchema = z.object({
  baseType: z.string(),
  tier: z.number().int(),
  mode: z.number().int(),
  locked: z.boolean(),
});

const btmDetailsSchema = btmSummarySchema.extend({
  revision: revisionSchema,
  changes: z.array(btmChangeSchema),
  tiers: z.array(z.object({
    tier: z.number().int(),
    baseTypes: z.array(z.string()),
  })),
  lockedBaseTypes: z.array(z.string()),
  unknownBaseTypes: z.array(z.string()),
  totalTiers: z.number().int().nonnegative().nullable(),
  catchallTier: z.number().int().nonnegative().nullable(),
  acceptedBaseTypeCount: z.number().int().nonnegative(),
  assignedBaseTypeCount: z.number().int().nonnegative(),
  unassignedBaseTypes: z.array(z.string()),
  assignments: z.array(z.object({
    baseType: z.string(),
    tier: z.number().int(),
    entryIds: z.array(z.string()),
    locked: z.boolean(),
  })).optional(),
});

const listBtmSchema = z.object({
  revision: revisionSchema,
  btms: z.array(btmSummarySchema),
});

type BridgeError = {error: {code: string; message?: string; details?: unknown}};

function isBridgeError(value: unknown): value is BridgeError {
  return value != null && typeof value === "object" && "error" in value;
}

function unwrap<T>(value: T | BridgeError): T {
  if (isBridgeError(value)) {
    const details = value.error.details == null ? "" : ` ${JSON.stringify(value.error.details)}`;
    throw new Error(`${value.error.code}${value.error.message ? `: ${value.error.message}` : ""}${details}`);
  }
  return value;
}

export class TierCatalog {
  constructor(private readonly bridge: Pick<Bridge, "call">) {}

  async listTierLists(): Promise<TierListListResult> {
    const raw = await this.bridge.call<unknown>("listTierLists", [], 60_000);
    return listTierListsSchema.parse(unwrap(raw)) as TierListListResult;
  }

  async getTierList(tierListId: string | number): Promise<TierListDetails> {
    const raw = await this.bridge.call<unknown>("getTierList", [String(tierListId)], 60_000);
    return tierListDetailsSchema.parse(unwrap(raw)) as TierListDetails;
  }

  async listBtm(): Promise<BtmListResult> {
    const raw = await this.bridge.call<unknown>("listBtm", [], 60_000);
    return listBtmSchema.parse(unwrap(raw)) as BtmListResult;
  }

  async getBtm(btmName: string, includeAssignments = false): Promise<BtmDetails> {
    const raw = await this.bridge.call<unknown>("getBtm", [btmName, {includeAssignments}], 60_000);
    return btmDetailsSchema.parse(unwrap(raw)) as BtmDetails;
  }
}
