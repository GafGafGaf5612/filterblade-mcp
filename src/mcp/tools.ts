import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {z} from "zod";
import type {FilterBladeSession} from "../filterblade/session.js";
import type {MyFiltersDuplicateInput, MyFiltersSaveInput} from "../filterblade/myfilters.js";
import type {CustomRuleOp, EditOp, EditStyle, ListEntriesFilter, ListRulesFilter, TierStructureOp} from "../filterblade/types.js";

export type ToolHooks = {
  onToolStart?: () => void;
  onToolEnd?: () => {error?: string} | void;
};

function textResult(value: unknown): {content: Array<{type: "text"; text: string}>} {
  return {content: [{type: "text", text: JSON.stringify(value, null, 2)}]};
}

function withWarning(value: unknown, warning: string): unknown {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    const existing = Array.isArray(object.warnings) ? (object.warnings as unknown[]) : [];
    return {...object, warnings: [...existing, warning]};
  }
  return {result: value, warnings: [warning]};
}

function errorResult(error: unknown): {
  isError: true;
  content: Array<{type: "text"; text: string}>;
} {
  const message = error instanceof Error ? error.message : String(error);
  return {isError: true, content: [{type: "text", text: JSON.stringify({error: message}, null, 2)}]};
}

const colorSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|[a-zA-Z]+)$/, "expected a hex, rgb/rgba, or named CSS color");

const entryKindSchema = z.enum(["catalog", "custom", "tier", "section", "filler", "comment", "unknown"]);

const entryIdInputSchema = z.union([z.string().min(1), z.number().int().nonnegative()]);

const soundSchema = z.object({
  ident: z.enum([
    "PlayAlertSound",
    "PlayAlertSoundPositional",
    "CustomAlertSound",
    "CommunitySound",
  ]),
  id: z.union([z.string().min(1), z.number().int()]),
  volume: z.number().int().min(0).max(300),
});

const effectSchema = z.object({
  color: z.string().min(1),
  temp: z.boolean().optional(),
});

const minimapSchema = z.object({
  size: z.number().int().min(0).max(2),
  color: z.string().min(1),
  shape: z.string().min(1),
});

const styleSchema = z.object({
  textColor: colorSchema.nullable().optional(),
  borderColor: colorSchema.nullable().optional(),
  backgroundColor: colorSchema.nullable().optional(),
  fontSize: z.number().int().min(1).max(100).nullable().optional(),
  sound: soundSchema.nullable().optional(),
  effect: effectSchema.nullable().optional(),
  minimap: minimapSchema.nullable().optional(),
  disableDropSound: z.boolean().nullable().optional(),
  styleCombo: z.string().min(1).max(200).nullable().optional(),
});

const bulkTargetSchema = z.object({
  tier: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  section: z.string().min(1).optional(),
  entryIds: z.array(z.union([z.string().min(1), z.number().int()])).min(1).max(500).optional(),
  includeInactive: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const bulkConditionSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("setCondition"),
    ident: z.string().min(1),
    operator: z
      .union([z.string().min(1), z.tuple([z.string().min(1), z.number().int().nonnegative()])])
      .optional(),
    value: z.unknown(),
    identIndex: z.number().int().positive().optional(),
    lineIndex: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal("removeCondition"),
    ident: z.string().min(1),
    identIndex: z.number().int().positive().optional(),
    lineIndex: z.number().int().nonnegative().optional(),
  }),
]);

export function createServer(session: FilterBladeSession, hooks: ToolHooks = {}): McpServer {
  const server = new McpServer({name: "filterblade-mcp", version: "0.1.0"});

  let queue: Promise<unknown> = Promise.resolve();
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.then(operation, operation);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function handle<T>(operation: () => Promise<T>): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
    return serialized(async () => {
      hooks.onToolStart?.();
      let result: ReturnType<typeof textResult> | ReturnType<typeof errorResult>;
      let value: T | undefined;
      let failed = false;
      try {
        value = await operation();
        result = textResult(value);
      } catch (error) {
        failed = true;
        result = errorResult(error);
      }
      const end = hooks.onToolEnd?.();
      if (end?.error) {
        // The operation already finished (possibly committed). Replacing its
        // result with an error would hide the opId/revision and invite a retry
        // that applies the mutation twice. Surface the dialog as a warning.
        if (failed) return result;
        return textResult(withWarning(value, end.error));
      }
      return result;
    });
  }

  function handleJournal<T>(operation: () => Promise<T>): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
    return (async () => {
      try {
        return textResult(await operation());
      } catch (error) {
        return errorResult(error);
      }
    })();
  }

  server.registerTool(
    "fb_status",
    {
      title: "FilterBlade status",
      description:
        "Report browser, login, loaded filter, strictness, revision, saved checkpoint, unsaved changes, and rules at risk.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.status()),
  );

  server.registerTool(
    "fb_open",
    {
      title: "Open FilterBlade",
      description: "Re-inject the bridge and focus the live FilterBlade page, optionally opening a rule.",
      inputSchema: {
        rule: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.open({
          ...(args.rule == null ? {} : {rule: args.rule}),
        }),
      ),
  );

  server.registerTool(
    "fb_navigate",
    {
      title: "Navigate FilterBlade",
      description:
        "Switch the visible FilterBlade screen. Supported screens: start, overview, customize, simulate, saveLoad, style, advanced, download. Reports the previous screen and current status.",
      inputSchema: {
        screen: z.enum(["start", "overview", "customize", "simulate", "saveLoad", "style", "advanced", "download"]),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.navigate(args.screen)),
  );

  server.registerTool(
    "fb_import_filter",
    {
      title: "Import a raw .filter file",
      description:
        "Replace the current base filter with a local .filter file's text and load it as FilterBlade's Custom base. This snapshots the previous state and rolls back on failure. The Custom base exposes only the Soft strictness and is session-scoped: export the result with fb_export_strictness or save it to My Filters. Requires expectedRevision and confirm: IMPORT.",
      inputSchema: {
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        confirm: z.enum(["IMPORT"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.importFilter({
          path: args.path,
          expectedRevision: args.expectedRevision,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_rules",
    {
      title: "List rules",
      description: "List filter rules with activity, style, and stable ids. Supports query, type, tier, and pagination.",
      inputSchema: {
        query: z.string().optional(),
        type: z.string().optional(),
        tier: z.string().optional(),
        activeOnly: z.boolean().optional(),
        hasDelta: z.boolean().optional(),
        cursor: z.string().regex(/^\d+$/, "cursor must be a non-negative integer").optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.listRules(args as ListRulesFilter)),
  );

  server.registerTool(
    "fb_get_rule",
    {
      title: "Get rule",
      description: "Return one rule's conditions, effective style, delta flag, and raw entry text.",
      inputSchema: {id: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getRule(args.id)),
  );

  server.registerTool(
    "fb_recover_operation",
    {
      title: "Recover an unfinished edit",
      description:
        "Resolve an unfinished operation after inspecting the page. Requires the exact confirm token RECOVER. Use rolled_back when the page still matches the pre-edit state and committed when it matches the post-edit state.",
      inputSchema: {
        opId: z.string().min(1),
        resolution: z.enum(["rolled_back", "committed"]),
        confirm: z.string().min(1),
      },
    },
    (args) => handle(() => session.recoverOperation(args.opId, args.resolution, args.confirm)),
  );

  server.registerTool(
    "fb_list_operations",
    {
      title: "List edit operations",
      description:
        "Read recent edit operation records without contacting the browser. Use this when fb_status is unavailable or to inspect pending and unknown operations before recovery.",
      inputSchema: {limit: z.number().int().min(1).max(200).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.listOperations(args.limit)),
  );

  server.registerTool(
    "fb_get_operation",
    {
      title: "Get operation",
      description:
        "Read one operation record and its result without contacting the browser. Use the operationId returned by an async load, revert, export, or My Filters load. `running` says whether this server still owns the task.",
      inputSchema: {opId: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getOperation(args.opId)),
  );

  server.registerTool(
    "fb_wait_operation",
    {
      title: "Wait for operation",
      description:
        "Poll one operation record until it is committed, failed, or rolled back, or until the timeout. Unknown and applied records keep waiting. Reads the journal only; after a server restart use fb_status and fb_recover_operation.",
      inputSchema: {
        opId: z.string().min(1),
        timeoutMs: z.number().int().min(0).max(55_000).optional(),
        pollMs: z.number().int().min(50).max(5_000).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handleJournal(() => session.waitOperation(args.opId, args.timeoutMs, args.pollMs)),
  );

  server.registerTool(
    "fb_list_entries",
    {
      title: "List all entries",
      description:
        "Read every entry kind (catalog, custom, tier, section, filler, comment) with stable entryIds, appearance, section, style subscription, and delta flags. Cursors are bound to the revision.",
      inputSchema: {
        kind: z.union([entryKindSchema, z.literal("all")]).optional(),
        query: z.string().min(1).optional(),
        section: z.string().min(1).optional(),
        activeOnly: z.boolean().optional(),
        hasDelta: z.boolean().optional(),
        hasSound: z.boolean().optional(),
        hasEffect: z.boolean().optional(),
        hasMinimap: z.boolean().optional(),
        disableDropSound: z.boolean().optional(),
        styleCombo: z.string().min(1).optional(),
        hasStyleCombo: z.boolean().optional(),
        cursor: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.listEntries(args as ListEntriesFilter)),
  );

  server.registerTool(
    "fb_get_entry",
    {
      title: "Get one entry",
      description:
        "Read one entry by its stable entryId, including structured conditions, raw filter text, appearance, section, and capabilities.",
      inputSchema: {entryId: entryIdInputSchema},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getEntry(args.entryId)),
  );

  server.registerTool(
    "fb_list_custom_rules",
    {
      title: "List custom rules",
      description:
        "Read-only list of loaded custom rules with stable entryId, name, active/frozen state, priority, target waypoint/section, builder, tier-list group, style summary, and condition count. Requires the filter to be loaded in Customize; otherwise returns CUSTOMIZER_NOT_LOADED. The result is bound to the current revision.",
      inputSchema: {query: z.string().min(1).max(200).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.listCustomRules(args.query)),
  );

  server.registerTool(
    "fb_get_custom_rule",
    {
      title: "Get custom rule",
      description:
        "Read-only details for one loaded custom rule by entryId: conditions with lineIndex and identIndex for duplicate idents, actions, target waypoint/section, priority, style, and raw text. Requires the filter to be loaded in Customize; otherwise returns CUSTOMIZER_NOT_LOADED.",
      inputSchema: {entryId: entryIdInputSchema},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getCustomRule(args.entryId)),
  );

  server.registerTool(
    "fb_list_sections",
    {
      title: "List sections",
      description:
        "Read-only list of loaded filter sections/waypoints with stable id, name, short name, internal order, owning entryId, and section tags, plus orphan section comments that have no waypoint. Requires the filter to be loaded in Customize; otherwise returns CUSTOMIZER_NOT_LOADED.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listSections()),
  );

  server.registerTool(
    "fb_resolve_entry",
    {
      title: "Resolve an entry name",
      description:
        "Resolve a display name to stable entry candidates. Returns every match with exact/caseInsensitive/substring quality and marks the result ambiguous unless there is exactly one strong match.",
      inputSchema: {
        name: z.string().min(1),
        kind: entryKindSchema.optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.resolveEntry(args.name, args.kind)),
  );

  server.registerTool(
    "fb_list_appearance_options",
    {
      title: "List appearance options",
      description:
        "Read valid sound types, built-in sounds, community sounds, effect colors, minimap sizes/colors/shapes, and style combo ids for the loaded filter. Values are bound to the current revision.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.appearanceOptions()),
  );

  server.registerTool(
    "fb_simulate",
    {
      title: "Simulate drops",
      description:
        "Generate virtual drops with FilterBlade's LootSimulator and report the winning rule, visibility, and style for each item. Read-only: the filter revision must be unchanged afterwards. Use seed for repeatable samples, sections to limit item categories, and limit to cap the returned items.",
      inputSchema: {
        count: z.number().int().min(1).max(2000).optional(),
        seed: z.number().int().min(0).max(4294967295).optional(),
        areaLevel: z.number().int().min(1).max(99).optional(),
        expensiveMode: z.boolean().optional(),
        bonusModifiers: z
          .array(
            z.enum([
              "Corrupted",
              "Quality",
              "Unique",
              "Rare",
              "Synthesized",
              "Fractured",
              "Influenced",
              "Mirrored",
              "Identified",
            ]),
          )
          .optional(),
        sections: z.array(z.string().min(1)).min(1).optional(),
        includeText: z.boolean().optional(),
        includeContinueMatches: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).optional(),
        expectedRevision: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.simulate(args)),
  );

  server.registerTool(
    "fb_list_themes",
    {
      title: "List themes",
      description:
        "Read-only list of the filter themes (FilterBlade calls them styles) available for the current base filter, with descriptions and the current theme. Also reports how many Theme-editor changes would block a theme switch.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listThemes()),
  );

  server.registerTool(
    "fb_set_theme",
    {
      title: "Set theme",
      description:
        "Switch the loaded filter to another theme/style, preserving user change groups. Refuses while Theme-editor changes exist because FilterBlade would discard them. Requires expectedRevision; use dryRun first.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        theme: z.string().min(1),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.setTheme({
          expectedRevision: args.expectedRevision,
          theme: args.theme,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_filter_bases",
    {
      title: "List filter bases",
      description:
        "Read-only list of the base filters available in FilterBlade with their strictness levels and themes, plus the current base filter, strictness, and theme.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listFilterBases()),
  );

  server.registerTool(
    "fb_create_filter",
    {
      title: "Create a filter from a base",
      description:
        "Switch the editor to a base filter, strictness, and theme, then discard the previous user change groups so the result is a clean starting filter. This replaces the working filter; take a snapshot first. Requires expectedRevision and confirm: CREATE. Use dryRun to validate the target without changing anything. Save the result to My Filters separately.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        baseFilter: z.string().min(1),
        strictness: z.string().min(1).optional(),
        theme: z.string().min(1).optional(),
        dryRun: z.boolean().optional(),
        confirm: z.enum(["CREATE"]).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.createFilter({
          expectedRevision: args.expectedRevision,
          baseFilter: args.baseFilter,
          ...(args.strictness == null ? {} : {strictness: args.strictness}),
          ...(args.theme == null ? {} : {theme: args.theme}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.confirm == null ? {} : {confirm: args.confirm}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_tier_lists",
    {
      title: "List tier lists",
      description:
        "Read-only list of every FilterBlade tier list with its stable tierListId, label, entry count, tiers, groups, builders, and lock count. The result is bound to the current revision.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listTierLists()),
  );

  server.registerTool(
    "fb_get_tier_list",
    {
      title: "Get tier list",
      description:
        "Read-only view of one tier list by stable tierListId, including each entry's tier, base types, visibility, style combo, and locked base types. The result is bound to the current revision.",
      inputSchema: {tierListId: entryIdInputSchema},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getTierList(args.tierListId)),
  );

  server.registerTool(
    "fb_list_btm",
    {
      title: "List base tier mappings",
      description:
        "Read-only list of base-tier-mapping (BTM) definitions and current layers with tier counts, catchall flags, change counts, locks, and layer ids. The result is bound to the current revision.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listBtm()),
  );

  server.registerTool(
    "fb_get_btm",
    {
      title: "Get base tier mapping",
      description:
        "Read-only view of one BTM layer by btmName: every tier, layer changes, lock modes, unknown base types, accepted/assigned counts, and the unassigned base types that can be added. Set includeAssignments for the full per-base type list. The result is bound to the current revision.",
      inputSchema: {
        btmName: z.string().min(1),
        includeAssignments: z.boolean().optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getBtm(args.btmName, args.includeAssignments ?? false)),
  );

  server.registerTool(
    "fb_edit_btm",
    {
      title: "Edit base tier mapping",
      description:
        "Apply base-tier-mapping (BTM) changes in one batch. Target one btmName. Requires expectedRevision from fb_status or fb_get_btm. Use dryRun first. Use add for an accepted but unassigned base from fb_get_btm.unassignedBaseTypes, set to move/relock an assigned base, remove to return it to the catchall tier, and clear to restore its initial tier. Base types outside the BTM's accepted set return BASE_TYPE_NOT_IN_BTM. Catchall removal needs a BTM with a catchall tier.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        btmName: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
        dryRun: z.boolean().optional(),
        ops: z
          .array(
            z.discriminatedUnion("op", [
              z.object({
                op: z.literal("set"),
                baseType: z.string().min(1),
                tier: z.number().int().min(0).max(100),
                mode: z.union([z.literal(0), z.literal(2)]).optional(),
              }),
              z.object({
                op: z.literal("add"),
                baseType: z.string().min(1),
                tier: z.number().int().min(0).max(100),
                mode: z.union([z.literal(0), z.literal(2)]).optional(),
              }),
              z.object({
                op: z.literal("remove"),
                baseType: z.string().min(1),
              }),
              z.object({
                op: z.literal("clear"),
                baseType: z.string().min(1),
              }),
            ]),
          )
          .min(1),
      },
    },
    (args) =>
      handle(() =>
        session.editBtm({
          expectedRevision: args.expectedRevision,
          btmName: args.btmName,
          ops: args.ops,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_btm_layer",
    {
      title: "Edit BTM layer",
      description:
        "Reset one BTM layer to its initial tiers, lock every accepted base, or unlock every base. FilterBlade stores exactly one merged BTM layer; create/duplicate/rename layers are not supported. Requires expectedRevision; supports dryRun.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        btmName: z.string().min(1),
        op: z.enum(["reset", "lockAll", "unlockAll"]),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.editBtmLayer({
          expectedRevision: args.expectedRevision,
          btmName: args.btmName,
          op: args.op,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_tier_list",
    {
      title: "Edit tier list",
      description:
        "Apply tier-list moves, adds, removes, and locks for one tierListId. Target a tier by targetTier, or by targetEntryId when the tier has multiple entries (or to target a specific panel directly). Requires expectedRevision. Use dryRun first. Moves preserve the item's lock state; add requires an item not already in the list.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        tierListId: entryIdInputSchema,
        idempotencyKey: z.string().min(1).max(200).optional(),
        dryRun: z.boolean().optional(),
        ops: z
          .array(
            z.discriminatedUnion("op", [
              z.object({
                op: z.literal("move"),
                items: z.array(z.string().min(1)).min(1),
                targetTier: z.string().max(200).optional(),
                targetEntryId: entryIdInputSchema.optional(),
              }),
              z.object({
                op: z.literal("add"),
                items: z.array(z.string().min(1)).min(1),
                targetTier: z.string().max(200).optional(),
                targetEntryId: entryIdInputSchema.optional(),
              }),
              z.object({
                op: z.literal("remove"),
                items: z.array(z.string().min(1)).min(1),
              }),
              z.object({
                op: z.literal("lock"),
                items: z.array(z.string().min(1)).min(1),
                locked: z.boolean(),
              }),
            ]),
          )
          .min(1),
      },
    },
    (args) =>
      handle(() =>
        session.editTierList({
          expectedRevision: args.expectedRevision,
          tierListId: args.tierListId,
          ops: args.ops,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_tier_structure",
    {
      title: "Edit tier entry structure",
      description:
        "Add, rename, remove, or reorder tier entries in one tierListId. addTier creates an empty custom tier entry; renameTier works on fixed and custom tier entries; removeTier removes an empty custom tier entry, or with mode: move moves its items to moveToEntryId/moveToTier (defaulting to the hidden panel) before removal; reorderTiers changes the persisted display order of custom tiers only and does not change the compiled filter order. Fixed tier levels cannot be created, deleted, or reordered. Requires expectedRevision; use dryRun first.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        tierListId: entryIdInputSchema,
        idempotencyKey: z.string().min(1).max(200).optional(),
        dryRun: z.boolean().optional(),
        ops: z
          .array(
            z.discriminatedUnion("op", [
              z.object({
                op: z.literal("addTier"),
                name: z.string().min(1).max(200).optional(),
                builderName: z.string().min(1).max(200).optional(),
              }),
              z.object({
                op: z.literal("renameTier"),
                entryId: entryIdInputSchema,
                name: z.string().min(1).max(200),
              }),
              z.object({
                op: z.literal("removeTier"),
                entryId: entryIdInputSchema,
                mode: z.enum(["reject", "move"]).optional(),
                moveToEntryId: entryIdInputSchema.optional(),
                moveToTier: z.string().min(1).max(100).optional(),
              }),
              z.object({
                op: z.literal("reorderTiers"),
                order: z.array(entryIdInputSchema).min(1).max(200),
                builderName: z.string().min(1).max(200).optional(),
              }),
            ]),
          )
          .min(1),
      },
    },
    (args) =>
      handle(() =>
        session.editTierStructure({
          expectedRevision: args.expectedRevision,
          tierListId: args.tierListId,
          ops: args.ops as TierStructureOp[],
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_rules",
    {
      title: "Edit rules",
      description:
        "Apply color, font-size, Show/Hide/Disable, sound, effect, minimap, DisableDropSound, or style-combo edits in one batch. Target a catalog rule by id or stable entryId, or an editable custom conditional rule by entryId. Null clears a value. Requires expectedRevision from fb_status. Use dryRun first.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
        dryRun: z.boolean().optional(),
        allowInactive: z.boolean().optional(),
        edits: z
          .array(
            z.object({
              id: z.string().min(1).optional(),
              entryId: entryIdInputSchema.optional(),
              style: styleSchema.optional(),
              visibility: z.enum(["Show", "Hide", "Disable"]).optional(),
            }),
          )
          .min(1)
          .refine(
            (edits) => edits.every((edit) => edit.id != null || edit.entryId != null),
            {message: "each edit needs id or entryId"},
          )
          .refine(
            (edits) =>
              edits.every(
                (edit) =>
                  edit.visibility != null ||
                  (edit.style != null && Object.keys(edit.style).length > 0),
              ),
            {message: "each edit needs style or visibility"},
          ),
      },
    },
    (args) =>
      handle(() =>
        session.editRules({
          expectedRevision: args.expectedRevision,
          edits: args.edits as EditOp[],
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.allowInactive == null ? {} : {allowInactive: args.allowInactive}),
        }),
      ),
  );

  server.registerTool(
    "fb_bulk_edit_rules",
    {
      title: "Bulk edit rules",
      description:
        "Apply one style and/or visibility change to every matching rule. Select by catalog tier (tier), catalog type, name query, a custom-rule section, or explicit entryIds. Selectors are ANDed; entryIds cannot be combined with other selectors. Set detachStyleCombos to clear active style combos so individual style fields apply. Requires expectedRevision; use dryRun first. Default limit 100, hard cap 500. Returns the matched targets and the underlying edit operation.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        target: bulkTargetSchema,
        style: styleSchema.optional(),
        visibility: z.enum(["Show", "Hide", "Disable"]).optional(),
        detachStyleCombos: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.bulkEditRules({
          expectedRevision: args.expectedRevision,
          target: args.target,
          ...(args.style == null ? {} : {style: args.style as EditStyle}),
          ...(args.visibility == null ? {} : {visibility: args.visibility}),
          ...(args.detachStyleCombos == null ? {} : {detachStyleCombos: args.detachStyleCombos}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_bulk_edit_custom_rules",
    {
      title: "Bulk edit custom rule conditions",
      description:
        "Apply one condition set/remove operation to every matching loaded custom rule. Select by section, query, or entryIds; catalog rules are excluded because their conditions are not editable. Requires expectedRevision and the filter loaded in Customize. Supports dryRun. Default limit 100, hard cap 500.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        target: z.object({
          query: z.string().min(1).optional(),
          section: z.string().min(1).optional(),
          entryIds: z.array(z.union([z.string().min(1), z.number().int()])).min(1).max(500).optional(),
          includeInactive: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        }),
        condition: bulkConditionSchema,
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.bulkEditCustomRules({
          expectedRevision: args.expectedRevision,
          target: args.target,
          condition: args.condition,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_lint_filter",
    {
      title: "Lint filter",
      description:
        "Read-only analysis of the active rules in the loaded filter: duplicate rules, duplicate conditions, rules shadowed by identical conditions with a different action, rules unreachable after a catch-all, condition count/line limits, and lines over maxLineLength (default 4096). Inactive and frozen rules are skipped because they are not emitted. Returns structured issues with rule names, entryIds, and filter order.",
      inputSchema: {
        maxLineLength: z.number().int().min(80).max(65536).optional(),
        maxIssues: z.number().int().min(1).max(1000).optional(),
        maxConditions: z.number().int().min(1).max(1000).optional(),
        maxConditionLines: z.number().int().min(1).max(1000).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.lintFilter({
          ...(args.maxLineLength == null ? {} : {maxLineLength: args.maxLineLength}),
          ...(args.maxIssues == null ? {} : {maxIssues: args.maxIssues}),
          ...(args.maxConditions == null ? {} : {maxConditions: args.maxConditions}),
          ...(args.maxConditionLines == null ? {} : {maxConditionLines: args.maxConditionLines}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_custom_rule",
    {
      title: "Edit custom rule",
      description:
        "Edit loaded custom rules only: add from a template, clone an existing rule, remove a rule, rename, set target section, set priority, or set/remove a condition. Requires expectedRevision from fb_status and the filter loaded in Customize. Supports dryRun. Rejects frozen templates, tier entries, sections, fillers, and comments. Duplicate idents use identIndex.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
        dryRun: z.boolean().optional(),
        allowInactive: z.boolean().optional(),
        ops: z
          .array(
            z.discriminatedUnion("op", [
              z.object({
                op: z.literal("add"),
                templateBuilderName: z.string().min(1).optional(),
                templateEntryId: z.string().min(1).optional(),
                newEntryId: z.string().min(1).optional(),
                name: z.string().min(1).max(200).optional(),
                targetWaypoint: z.string().min(1).optional(),
                priority: z.number().int().min(0).max(1_000_000).optional(),
              }),
              z.object({
                op: z.literal("clone"),
                entryId: entryIdInputSchema,
                newEntryId: z.string().min(1).optional(),
                name: z.string().min(1).max(200),
                targetWaypoint: z.string().min(1).optional(),
                priority: z.number().int().min(0).max(1_000_000).optional(),
              }),
              z.object({
                op: z.literal("remove"),
                entryId: entryIdInputSchema,
              }),
              z.object({
                op: z.literal("rename"),
                entryId: entryIdInputSchema,
                name: z.string().min(1).max(200),
              }),
              z.object({
                op: z.literal("setTarget"),
                entryId: entryIdInputSchema,
                waypointId: z.string().min(1),
              }),
              z.object({
                op: z.literal("setPriority"),
                entryId: entryIdInputSchema,
                priority: z.number().int().min(0).max(1_000_000),
              }),
              z.object({
                op: z.literal("setCondition"),
                entryId: entryIdInputSchema,
                ident: z.string().min(1),
                operator: z
                  .union([z.string().min(1), z.tuple([z.string().min(1), z.number().int().nonnegative()])])
                  .optional(),
                value: z.unknown(),
                identIndex: z.number().int().positive().optional(),
                lineIndex: z.number().int().nonnegative().optional(),
              }),
              z.object({
                op: z.literal("removeCondition"),
                entryId: entryIdInputSchema,
                ident: z.string().min(1),
                identIndex: z.number().int().positive().optional(),
                lineIndex: z.number().int().nonnegative().optional(),
              }),
            ]),
          )
          .min(1),
      },
    },
    (args) =>
      handle(() =>
        session.editCustomRule({
          expectedRevision: args.expectedRevision,
          ops: args.ops as CustomRuleOp[],
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.allowInactive == null ? {} : {allowInactive: args.allowInactive}),
        }),
      ),
  );

  server.registerTool(
    "fb_save_state",
    {
      title: "Save local checkpoint",
      description:
        "Write the live state to state/current.filterBladeSaveFile, or to another path inside the project, and verify the round trip.",
      inputSchema: {path: z.string().min(1).optional()},
    },
    (args) => handle(() => session.saveState(args.path)),
  );

  server.registerTool(
    "fb_load_state",
    {
      title: "Load local checkpoint",
      description: "Load a save file into the live page after checking expectedRevision and the filter base version. Pass async: true to return an operationId immediately; poll fb_get_operation or fb_wait_operation.",
      inputSchema: {
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
        allowBaseMismatch: z.boolean().optional(),
        async: z.boolean().optional(),
      },
    },
    (args) => {
      const opts = {
        ...(args.allowBaseMismatch == null ? {} : {allowBaseMismatch: args.allowBaseMismatch}),
        ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
      };
      return handle<unknown>(() =>
        args.async
          ? session.startLoadState(args.path, args.expectedRevision, opts)
          : session.loadState(args.path, args.expectedRevision, opts),
      );
    },
  );

  server.registerTool(
    "fb_export_all",
    {
      title: "Export all strictnesses",
      description:
        "Generate one .filter file for every strictness using the real filter name, write a manifest, and restore the original working strictness. Pass async: true for an operationId.",
      inputSchema: {
        outDir: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
        async: z.boolean().optional(),
      },
    },
    (args) => {
      const input = {
        ...(args.outDir == null ? {} : {outDir: args.outDir}),
        ...(args.name == null ? {} : {name: args.name}),
      };
      return handle<unknown>(() =>
        args.async
          ? session.startExportAll(input, args.idempotencyKey)
          : session.exportAll(input, args.idempotencyKey),
      );
    },
  );

  server.registerTool(
    "fb_export_strictness",
    {
      title: "Export one strictness",
      description:
        "Generate a .filter file for one named strictness, write a manifest, and leave the working strictness unchanged. Use fb_export_all for every level.",
      inputSchema: {
        strictness: z.string().min(1),
        outDir: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) => {
      const input = {
        strictness: args.strictness,
        ...(args.outDir == null ? {} : {outDir: args.outDir}),
        ...(args.name == null ? {} : {name: args.name}),
      };
      return handle(() => session.exportStrictness(input, args.idempotencyKey));
    },
  );

  server.registerTool(
    "fb_list_snapshots",
    {
      title: "List snapshots",
      description: "List local state snapshots, newest first, with labels and revisions.",
      inputSchema: {limit: z.number().int().min(1).max(200).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.listSnapshots(args.limit)),
  );

  server.registerTool(
    "fb_diff",
    {
      title: "Diff state",
      description:
        "Compare the live state to the base of the last mutation, or to a given snapshot, and return structured and text diffs.",
      inputSchema: {fromSnapshotId: z.string().min(1).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.diff(args.fromSnapshotId == null ? {} : {fromSnapshotId: args.fromSnapshotId}),
      ),
  );

  server.registerTool(
    "fb_diff_files",
    {
      title: "Diff two save files",
      description:
        "Compare two local .filterBladeSaveFile files inside the project without loading them into the page. Returns revisions, structured changes, and a text diff.",
      inputSchema: {
        left: z.string().min(1),
        right: z.string().min(1),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.diffFiles({left: args.left, right: args.right})),
  );

  server.registerTool(
    "fb_diff_live_file",
    {
      title: "Diff live filter against a file",
      description:
        "Compare the currently loaded filter with a local .filterBladeSaveFile inside the project. Returns file/live revisions, structured changes, and a text diff.",
      inputSchema: {path: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.diffLiveFile({path: args.path})),
  );

  server.registerTool(
    "fb_revert",
    {
      title: "Revert to snapshot",
      description: "Load a local snapshot into the live page after checking expectedRevision. Pass async: true for an operationId.",
      inputSchema: {
        snapshotId: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
        async: z.boolean().optional(),
      },
    },
    (args) =>
      handle<unknown>(() =>
        args.async
          ? session.startRevert(args.snapshotId, args.expectedRevision, args.idempotencyKey)
          : session.revert(args.snapshotId, args.expectedRevision, args.idempotencyKey),
      ),
  );

  server.registerTool(
    "fb_self_test",
    {
      title: "Self-test",
      description:
        "Run the golden export self-test, one edit check, and record the verified fingerprint. Temporarily loads and restores the golden fixture; login is not required.",
      inputSchema: {},
    },
    () =>
      handle(async () => {
        const candidate = session as FilterBladeSession & {selfTest?: () => Promise<unknown>};
        if (typeof candidate.selfTest !== "function") {
          return {
            ok: false,
            reason: "SELF_TEST_REQUIRES_MANUAL",
            hint: "Open FilterBlade in the dedicated Chrome profile, log in, then run fb_self_test again.",
          };
        }
        return candidate.selfTest();
      }),
  );

  server.registerTool(
    "fb_set_strictness",
    {
      title: "Set strictness",
      description:
        "Switch the working strictness level. A later fb_save_state persists it; fb_export_all restores the original level.",
      inputSchema: {
        level: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) => handle(() => session.setStrictness(args.level, args.expectedRevision, args.idempotencyKey)),
  );

  server.registerTool(
    "fb_my_filters_list",
    {
      title: "List My Filters",
      description: "List the account's cloud-saved filters with names, iteration counts, and metadata.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.myFiltersList()),
  );

  server.registerTool(
    "fb_my_filters_load",
    {
      title: "Load My Filters entry",
      description: "Load a cloud-saved filter into the live page after checking expectedRevision. Pass async: true for an operationId.",
      inputSchema: {
        saveStateName: z.string().min(1),
        expectedRevision: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        idempotencyKey: z.string().min(1).max(200).optional(),
        allowBaseMismatch: z.boolean().optional(),
        async: z.boolean().optional(),
      },
    },
    (args) => {
      const opts = {
        ...(args.allowBaseMismatch == null ? {} : {allowBaseMismatch: args.allowBaseMismatch}),
        ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
      };
      return handle<unknown>(() =>
        args.async
          ? session.startMyFiltersLoad(
              args.saveStateName,
              args.expectedRevision,
              args.expectedIterationCount,
              opts,
            )
          : session.myFiltersLoad(
              args.saveStateName,
              args.expectedRevision,
              args.expectedIterationCount,
              opts,
            ),
      );
    },
  );

  server.registerTool(
    "fb_my_filters_save",
    {
      title: "Save to My Filters",
      description:
        "Create or update a cloud My Filters entry explicitly. Update requires saveStateName and expectedIterationCount. Requires confirm: SAVE, or confirm: PUBLISH when isPublic is true.",
      inputSchema: {
        mode: z.enum(["create", "update"]),
        name: z.string().min(1),
        saveStateName: z.string().min(1).optional(),
        description: z.string().optional(),
        isPublic: z.boolean().optional(),
        tags: z.array(z.number().int()).optional(),
        expectedRevision: z.string().min(1),
        expectedIterationCount: z.number().int().min(0).optional(),
        confirm: z.enum(["SAVE", "PUBLISH"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() => {
        if (args.mode === "update" && args.saveStateName == null) {
          throw new Error("saveStateName is required when mode=update");
        }
        if (args.mode === "update" && args.expectedIterationCount == null) {
          throw new Error("expectedIterationCount is required when mode=update");
        }
        const requiredConfirm = args.isPublic === true ? "PUBLISH" : "SAVE";
        if (args.confirm !== requiredConfirm) {
          throw new Error(`CONFIRM_REQUIRED: expected ${requiredConfirm}`);
        }
        const input: MyFiltersSaveInput = {
          mode: args.mode,
          name: args.name,
          expectedRevision: args.expectedRevision,
          ...(args.saveStateName == null ? {} : {saveStateName: args.saveStateName}),
          ...(args.description == null ? {} : {description: args.description}),
          ...(args.isPublic == null ? {} : {isPublic: args.isPublic}),
          ...(args.tags == null ? {} : {tags: args.tags}),
          ...(args.expectedIterationCount == null
            ? {}
            : {expectedIterationCount: args.expectedIterationCount}),
        };
        return session.myFiltersSave(input, args.idempotencyKey);
      }),
  );

  server.registerTool(
    "fb_my_filters_sharing",
    {
      title: "Read My Filters sharing state",
      description:
        "Read a cloud entry's public flag, game type, iteration count, and FilterBlade share link without changing it.",
      inputSchema: {saveStateName: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.myFiltersSharing(args.saveStateName)),
  );

  server.registerTool(
    "fb_my_filters_set_public",
    {
      title: "Publish or unpublish a cloud filter",
      description:
        "Change only the public flag of a cloud entry without overwriting its saved content. Requires expectedRevision, expectedIterationCount, and confirm: PUBLISH or UNPUBLISH.",
      inputSchema: {
        saveStateName: z.string().min(1),
        isPublic: z.boolean(),
        expectedRevision: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["PUBLISH", "UNPUBLISH"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.myFiltersSetPublic({
          saveStateName: args.saveStateName,
          isPublic: args.isPublic,
          expectedRevision: args.expectedRevision,
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
        }),
      ),
  );

  server.registerTool(
    "fb_my_filters_rename",
    {
      title: "Rename My Filters entry",
      description:
        "Rename a cloud-saved filter without overwriting its saved content. Requires saveStateName, the current expectedIterationCount, expectedRevision, and confirm: RENAME.",
      inputSchema: {
        saveStateName: z.string().min(1),
        newName: z.string().min(1),
        expectedRevision: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["RENAME"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.myFiltersRename(
          args.saveStateName,
          args.newName,
          args.expectedRevision,
          args.expectedIterationCount,
          args.idempotencyKey,
        ),
      ),
  );

  server.registerTool(
    "fb_my_filters_duplicate",
    {
      title: "Duplicate a filter in My Filters",
      description:
        "Create a new cloud filter from the current working filter or from another cloud save. The source content is copied unchanged; the new entry gets a new saveStateName, display name, and iteration count. Requires expectedRevision and confirm: DUPLICATE.",
      inputSchema: {
        name: z.string().min(1),
        sourceSaveStateName: z.string().min(1).optional(),
        description: z.string().optional(),
        isPublic: z.boolean().optional(),
        tags: z.array(z.number().int()).optional(),
        expectedRevision: z.string().min(1),
        confirm: z.enum(["DUPLICATE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() => {
        const input: MyFiltersDuplicateInput = {
          name: args.name,
          expectedRevision: args.expectedRevision,
          confirm: args.confirm,
          ...(args.sourceSaveStateName == null ? {} : {sourceSaveStateName: args.sourceSaveStateName}),
          ...(args.description == null ? {} : {description: args.description}),
          ...(args.isPublic == null ? {} : {isPublic: args.isPublic}),
          ...(args.tags == null ? {} : {tags: args.tags}),
        };
        return session.myFiltersDuplicate(input, args.idempotencyKey);
      }),
  );

  server.registerTool(
    "fb_my_filters_delete",
    {
      title: "Delete My Filters entry",
      description:
        "Delete a cloud-saved filter. Requires confirm: DELETE. A local backup is written before the cloud deletion.",
      inputSchema: {
        saveStateName: z.string().min(1),
        expectedRevision: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
      annotations: {destructiveHint: true},
    },
    (args) =>
      handle(() =>
        session.myFiltersDelete(
          args.saveStateName,
          args.expectedRevision,
          args.expectedIterationCount,
          args.confirm as "DELETE",
          args.idempotencyKey,
        ),
      ),
  );

  return server;
}
