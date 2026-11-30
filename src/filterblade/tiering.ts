import {z} from "zod";
import type {Bridge} from "./bridge.js";
import type {BtmEditChange, BtmEditInput} from "./types.js";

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
}
