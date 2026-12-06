import {z} from "zod";
import type {Bridge} from "./bridge.js";
import type {BtmEditChange, BtmEditInput, BtmLayerEditChange, BtmLayerEditInput, TierListEditChange, TierListEditInput, TierStructureChange, TierStructureEditInput} from "./types.js";

const revisionSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const btmEditChangeSchema = z.object({
  baseType: z.string(),
  from: z.object({tier: z.number().int(), mode: z.number().int()}),
  to: z.object({tier: z.number().int(), mode: z.number().int()}),
});

export const btmEditPayloadSchema = z.object({
  beforeRevision: revisionSchema,
  revision: revisionSchema,
  changes: z.array(btmEditChangeSchema),
  dryRun: z.boolean(),
  saveState: z.unknown(),
});

export type BtmEditPayload = z.infer<typeof btmEditPayloadSchema> & {saveState: unknown};

const btmLayerEditChangeSchema = z.object({
  op: z.enum(["reset", "lockAll", "unlockAll"]),
  btmName: z.string(),
  changeCount: z.number().int().nonnegative(),
  lockedCount: z.number().int().nonnegative(),
});

export const btmLayerEditPayloadSchema = z.object({
  beforeRevision: revisionSchema,
  revision: revisionSchema,
  change: btmLayerEditChangeSchema,
  dryRun: z.boolean(),
  saveState: z.unknown(),
});

export type BtmLayerEditPayload = z.infer<typeof btmLayerEditPayloadSchema> & {saveState: unknown};

const tierListPlacementSchema = z.object({
  entryId: z.string(),
  tier: z.string(),
  locked: z.boolean(),
});

const tierListEditChangeSchema = z.object({
  baseType: z.string(),
  from: tierListPlacementSchema.nullable(),
  to: tierListPlacementSchema.nullable(),
});

export const tierListEditPayloadSchema = z.object({
  beforeRevision: revisionSchema,
  revision: revisionSchema,
  changes: z.array(tierListEditChangeSchema),
  dryRun: z.boolean(),
  saveState: z.unknown(),
});

export type TierListEditPayload = z.infer<typeof tierListEditPayloadSchema> & {saveState: unknown};

const tierStructureChangeSchema = z.object({
  entryId: z.string(),
  property: z.enum(["addTier", "renameTier", "removeTier", "reorderTiers"]),
  from: z.any(),
  to: z.any(),
});

export const tierStructureEditPayloadSchema = z.object({
  beforeRevision: revisionSchema,
  revision: revisionSchema,
  changes: z.array(tierStructureChangeSchema),
  createdEntryId: z.string().nullable(),
  dryRun: z.boolean(),
  saveState: z.unknown(),
});

export type TierStructureEditPayload = z.infer<typeof tierStructureEditPayloadSchema> & {saveState: unknown};

type BridgeError = {error: {code: string; message?: string; details?: unknown}};

export class TieringError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "TieringError";
  }
}

function isBridgeError(value: unknown): value is BridgeError {
  return value != null && typeof value === "object" && "error" in value;
}

function unwrap(value: unknown): unknown {
  if (isBridgeError(value)) {
    throw new TieringError(value.error.code, value.error.message, value.error.details);
  }
  return value;
}

export class TieringEditor {
  constructor(private readonly bridge: Pick<Bridge, "call">) {}

  async editBtm(input: BtmEditInput, opId: string): Promise<BtmEditPayload> {
    const raw = await this.bridge.call<unknown>(
      "applyBtmEdits",
      [
        input.btmName,
        input.ops,
        {
          expectedRevision: input.expectedRevision,
          dryRun: input.dryRun ?? false,
          opId,
        },
      ],
      120_000,
    );
    const value = unwrap(raw);
    const payload = value != null && typeof value === "object" && "data" in value
      ? (value as {data: unknown}).data
      : value;
    const data = btmEditPayloadSchema.parse(payload);
    if (data.saveState == null || typeof data.saveState !== "object") {
      throw new Error("STATE_INVALID: BTM edit returned no saveState");
    }
    return {...data, changes: data.changes as BtmEditChange[], saveState: data.saveState} as BtmEditPayload;
  }

  async editBtmLayer(input: BtmLayerEditInput, opId: string): Promise<BtmLayerEditPayload> {
    const raw = await this.bridge.call<unknown>(
      "applyBtmLayerOp",
      [
        input.btmName,
        input.op,
        {
          expectedRevision: input.expectedRevision,
          dryRun: input.dryRun ?? false,
          opId,
        },
      ],
      120_000,
    );
    const value = unwrap(raw);
    const payload = value != null && typeof value === "object" && "data" in value
      ? (value as {data: unknown}).data
      : value;
    const data = btmLayerEditPayloadSchema.parse(payload);
    if (data.saveState == null || typeof data.saveState !== "object") {
      throw new Error("STATE_INVALID: BTM layer edit returned no saveState");
    }
    return {...data, change: data.change as BtmLayerEditChange, saveState: data.saveState} as BtmLayerEditPayload;
  }

  async editTierList(input: TierListEditInput, opId: string): Promise<TierListEditPayload> {
    const raw = await this.bridge.call<unknown>(
      "applyTierListEdits",
      [
        String(input.tierListId),
        input.ops,
        {
          expectedRevision: input.expectedRevision,
          dryRun: input.dryRun ?? false,
          opId,
        },
      ],
      120_000,
    );
    const value = unwrap(raw);
    const payload = value != null && typeof value === "object" && "data" in value
      ? (value as {data: unknown}).data
      : value;
    const data = tierListEditPayloadSchema.parse(payload);
    if (data.saveState == null || typeof data.saveState !== "object") {
      throw new Error("STATE_INVALID: tier-list edit returned no saveState");
    }
    return {...data, changes: data.changes as TierListEditChange[], saveState: data.saveState} as TierListEditPayload;
  }

  async editTierStructure(input: TierStructureEditInput, opId: string): Promise<TierStructureEditPayload> {
    const raw = await this.bridge.call<unknown>(
      "applyTierStructureEdits",
      [
        String(input.tierListId),
        input.ops,
        {
          expectedRevision: input.expectedRevision,
          dryRun: input.dryRun ?? false,
          opId,
        },
      ],
      120_000,
    );
    const value = unwrap(raw);
    const payload = value != null && typeof value === "object" && "data" in value
      ? (value as {data: unknown}).data
      : value;
    const data = tierStructureEditPayloadSchema.parse(payload);
    if (data.saveState == null || typeof data.saveState !== "object") {
      throw new Error("STATE_INVALID: tier-structure edit returned no saveState");
    }
    return {...data, changes: data.changes as TierStructureChange[], saveState: data.saveState} as TierStructureEditPayload;
  }
}
