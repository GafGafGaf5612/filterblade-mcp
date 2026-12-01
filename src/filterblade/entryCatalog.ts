import {z} from "zod";
import type {Bridge} from "./bridge.js";
import type {
  AppearanceOptions,
  EntryDetails,
  EntryKind,
  EntrySummary,
  ListEntriesFilter,
  ListEntriesResult,
  ResolveEntryResult,
} from "./types.js";

const revisionSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const ruleStyleSchema = z.object({
  textColor: z.string().nullable(),
  borderColor: z.string().nullable(),
  backgroundColor: z.string().nullable(),
  fontSize: z.number().nullable(),
});

const soundSchema = z.object({
  ident: z.string(),
  id: z.string(),
  volume: z.number(),
}).nullable();

const effectSchema = z.object({
  color: z.string(),
  temp: z.boolean(),
}).nullable();

const minimapSchema = z.object({
  size: z.number(),
  color: z.string(),
  shape: z.string(),
}).nullable();

const entryKindSchema = z.enum(["catalog", "custom", "tier", "section", "filler", "comment", "unknown"]);

export const entrySummarySchema = z.object({
  entryId: z.string(),
  name: z.string(),
  kind: entryKindSchema,
  conditional: z.boolean(),
  active: z.boolean(),
  priority: z.union([z.number(), z.string()]).nullable(),
  section: z.string().nullable(),
  itemTag: z.string(),
  type: z.string(),
  tier: z.string(),
  hasDelta: z.boolean(),
  inactiveReason: z.string().nullable(),
  capabilities: z.array(z.string()),
  showHide: z.string().nullable(),
  style: ruleStyleSchema,
  styleCombo: z.string().nullable(),
  sound: soundSchema,
  effect: effectSchema,
  minimap: minimapSchema,
  disableDropSound: z.boolean().nullable(),
  order: z.number(),
});

const listEntriesBridgeSchema = z.object({
  revision: revisionSchema,
  entries: z.array(entrySummarySchema),
});

const entryDetailsSchema = entrySummarySchema.extend({
  revision: revisionSchema,
  conditions: z.array(z.object({
    ident: z.string(),
    operator: z.unknown(),
    value: z.unknown(),
    lineIndex: z.number().int().nonnegative().optional(),
    identIndex: z.number().int().positive().optional(),
    kind: z.enum(["condition", "action", "style", "metadata", "unknown"]).optional(),
  })),
  raw: z.string(),
});

const appearanceOptionsSchema = z.object({
  revision: revisionSchema,
  soundTypes: z.array(z.object({ident: z.string(), name: z.string()})),
  sounds: z.array(z.object({id: z.string(), name: z.string()})),
  communitySounds: z.array(z.string()),
  effectColors: z.array(z.string()),
  minimap: z.object({
    sizes: z.array(z.object({value: z.number(), label: z.string()})),
    colors: z.array(z.string()),
    shapes: z.array(z.string()),
  }),
  styleCombos: z.array(z.object({
    id: z.string(),
    category: z.string().nullable(),
    name: z.string().nullable(),
    description: z.string().nullable(),
  })),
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

function normalizeText(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase();
}

function cursorFor(revision: string, offset: number): string {
  return `${revision}|${offset}`;
}

function offsetFrom(cursor: string | undefined, revision: string): number {
  if (!cursor) return 0;
  const separator = cursor.lastIndexOf("|");
  if (separator < 0) throw new Error("INVALID_CURSOR");
  const cursorRevision = cursor.slice(0, separator);
  if (cursorRevision !== revision) {
    throw new Error(`CURSOR_STALE: cursor ${cursorRevision}, current ${revision}`);
  }
  const offset = Number(cursor.slice(separator + 1));
  if (!Number.isInteger(offset) || offset < 0) throw new Error("INVALID_CURSOR");
  return offset;
}

function matchesFilter(entry: EntrySummary, filter: ListEntriesFilter): boolean {
  if (filter.kind && filter.kind !== "all" && entry.kind !== filter.kind) return false;
  if (filter.section && entry.section !== filter.section) return false;
  if (filter.activeOnly && !entry.active) return false;
  if (filter.hasDelta && !entry.hasDelta) return false;
  if (filter.hasSound && entry.sound == null) return false;
  if (filter.hasEffect && entry.effect == null) return false;
  if (filter.hasMinimap && entry.minimap == null) return false;
  if (filter.disableDropSound && entry.disableDropSound !== true) return false;
  if (filter.styleCombo && entry.styleCombo !== filter.styleCombo) return false;
  if (filter.hasStyleCombo && entry.styleCombo == null) return false;
  if (filter.query) {
    const query = normalizeText(filter.query);
    const haystack = normalizeText(`${entry.name} ${entry.entryId} ${entry.section ?? ""}`);
    if (!haystack.includes(query)) return false;
  }
  return true;
}

export class EntryCatalog {
  private cache: {revision: string; entries: EntrySummary[]} | null = null;

  constructor(private readonly bridge: Pick<Bridge, "call">) {}

  async list(filter: ListEntriesFilter = {}): Promise<ListEntriesResult> {
    const current = await this.currentRevision();
    const catalog = await this.catalogFor(current);
    const revision = catalog.revision;
    const filtered = catalog.entries.filter((entry) => matchesFilter(entry, filter));
    const offset = offsetFrom(filter.cursor, revision);
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 100));
    const entries = filtered.slice(offset, offset + limit);
    return {
      revision,
      total: filtered.length,
      entries,
      nextCursor: offset + limit < filtered.length ? cursorFor(revision, offset + limit) : null,
    };
  }

  async get(entryId: string | number): Promise<EntryDetails> {
    const raw = await this.bridge.call<EntryDetails | BridgeError>("getEntry", [String(entryId)], 120_000);
    return entryDetailsSchema.parse(unwrap(raw)) as EntryDetails;
  }

  async options(): Promise<AppearanceOptions> {
    const raw = await this.bridge.call<AppearanceOptions | BridgeError>("appearanceOptions", [], 60_000);
    return appearanceOptionsSchema.parse(unwrap(raw)) as AppearanceOptions;
  }

  async resolve(name: string, kind?: EntryKind): Promise<ResolveEntryResult> {
    const catalog = await this.catalogFor(await this.currentRevision());
    const query = name.normalize("NFC");
    const lower = query.toLowerCase();
    const scored: Array<{score: number; match: "exact" | "caseInsensitive" | "substring"; entry: EntrySummary}> = [];
    for (const entry of catalog.entries) {
      if (kind && entry.kind !== kind) continue;
      const candidate = entry.name.normalize("NFC");
      const candidateLower = candidate.toLowerCase();
      let match: "exact" | "caseInsensitive" | "substring" | null = null;
      if (candidate === query) match = "exact";
      else if (candidateLower === lower) match = "caseInsensitive";
      else if (candidateLower.includes(lower)) match = "substring";
      if (match != null) {
        scored.push({score: match === "exact" ? 0 : match === "caseInsensitive" ? 1 : 2, match, entry});
      }
    }
    scored.sort((left, right) => left.score - right.score || left.entry.order - right.entry.order);
    const seen = new Set<string>();
    const matches = [];
    for (const {match, entry} of scored) {
      if (seen.has(entry.entryId)) continue;
      seen.add(entry.entryId);
      matches.push({
        entryId: entry.entryId,
        name: entry.name,
        kind: entry.kind,
        section: entry.section,
        conditional: entry.conditional,
        match,
      });
    }
    const strong = matches.filter((match) => match.match !== "substring");
    return {query: name, ambiguous: strong.length !== 1, matches};
  }

  private async currentRevision(): Promise<string> {
    const value = unwrap(await this.bridge.call<string | BridgeError>("revision"));
    return revisionSchema.parse(value);
  }

  private async catalogFor(revision: string): Promise<{revision: string; entries: EntrySummary[]}> {
    if (this.cache && this.cache.revision === revision) return this.cache;
    const raw = await this.bridge.call<unknown>("listEntries", [], 120_000);
    const parsed = listEntriesBridgeSchema.parse(unwrap(raw));
    this.cache = {revision: parsed.revision, entries: parsed.entries as EntrySummary[]};
    return this.cache;
  }
}
