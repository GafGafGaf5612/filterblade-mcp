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

const themeStyleSchema = styleSchema.omit({styleCombo: true});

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
  z.object({
    op: z.literal("setTarget"),
    waypointId: z.string().min(1),
  }),
  z.object({
    op: z.literal("setPriority"),
    priority: z.number().int().min(0).max(1_000_000),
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
    "fb_preview_filter",
    {
      title: "Preview compiled filter text",
      description:
        "Compile the filter for one or all strictness levels and return a sliced text preview without writing files or changing the live state.",
      inputSchema: {
        strictness: z.string().min(1).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(5000).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.previewFilter({
          ...(args.strictness == null ? {} : {strictness: args.strictness}),
          ...(args.offset == null ? {} : {offset: args.offset}),
          ...(args.limit == null ? {} : {limit: args.limit}),
        }),
      ),
  );

  server.registerTool(
    "fb_strictness_summary",
    {
      title: "Summarize strictness levels",
      description: "Compile every strictness level and report bytes and line counts.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.strictnessSummary()),
  );

  server.registerTool(
    "fb_compare_strictness",
    {
      title: "Compare two strictness levels",
      description:
        "Compile two strictness levels and return line counts plus lines only present in each level.",
      inputSchema: {
        left: z.string().min(1),
        right: z.string().min(1),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.compareStrictness(args.left, args.right)),
  );

  server.registerTool(
    "fb_search_rules",
    {
      title: "Search rules by condition",
      description:
        "Read-only rule search by name, baseType, class, rarity, tier, section, or a specific condition ident/value.",
      inputSchema: {
        query: z.string().min(1).optional(),
        baseType: z.string().min(1).optional(),
        class: z.string().min(1).optional(),
        rarity: z.string().min(1).optional(),
        ident: z.string().min(1).optional(),
        value: z.unknown().optional(),
        tier: z.string().min(1).optional(),
        section: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.searchRules({
          ...(args.query == null ? {} : {query: args.query}),
          ...(args.baseType == null ? {} : {baseType: args.baseType}),
          ...(args.class == null ? {} : {class: args.class}),
          ...(args.rarity == null ? {} : {rarity: args.rarity}),
          ...(args.ident == null ? {} : {ident: args.ident}),
          ...(args.value === undefined ? {} : {value: args.value}),
          ...(args.tier == null ? {} : {tier: args.tier}),
          ...(args.section == null ? {} : {section: args.section}),
          ...(args.limit == null ? {} : {limit: args.limit}),
          ...(args.offset == null ? {} : {offset: args.offset}),
        }),
      ),
  );

  server.registerTool(
    "fb_find_base_type",
    {
      title: "Find a base type",
      description:
        "Find every rule, tier-list placement, and BTM layer assignment for one base type.",
      inputSchema: {baseType: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.findBaseType(args.baseType)),
  );

  server.registerTool(
    "fb_suggest_contrast",
    {
      title: "Suggest readable colors",
      description:
        "Return the current text/background contrast and ranked alternatives for one entry.",
      inputSchema: {entryId: entryIdInputSchema},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.suggestContrast(String(args.entryId))),
  );

  server.registerTool(
    "fb_find_uncovered_base_types",
    {
      title: "Find uncovered base types",
      description:
        "List item base types from the game dictionary that no rule's BaseType condition covers.",
      inputSchema: {limit: z.number().int().min(1).max(1000).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.findUncoveredBaseTypes({
          ...(args.limit == null ? {} : {limit: args.limit}),
        }),
      ),
  );

  server.registerTool(
    "fb_coverage_report",
    {
      title: "Base-type coverage report",
      description:
        "For each requested base type, return matching rules with tier, section, visibility, and uncovered entries.",
      inputSchema: {
        baseTypes: z.array(z.string().min(1)).min(1).max(200),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.coverageReport(args.baseTypes)),
  );

  server.registerTool(
    "fb_doctor",
    {
      title: "Diagnose the FilterBlade bridge",
      description:
        "Check browser, login, bridge fingerprint, filter state, open operations, snapshots, paths, and lock file.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.doctor()),
  );

  server.registerTool(
    "fb_get_filter_stats",
    {
      title: "Filter statistics",
      description:
        "Read-only summary of the loaded filter: entry counts by kind/dataType/section, visible/hidden/inactive/frozen counts, style and action usage, unique base types, compiled size, change count, and tier-list count.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.filterStats()),
  );

  server.registerTool(
    "fb_fix_lint",
    {
      title: "Fix safe lint issues",
      description:
        "Remove duplicate conditions and empty BaseType conditions from custom rules, and optionally fix invalid style combos and low-contrast colors on any rule. Use dryRun first.",
      inputSchema: {
        codes: z
          .array(z.enum(["DUPLICATE_CONDITION", "EMPTY_BASE_TYPE_LIST", "LOW_CONTRAST", "INVALID_STYLE_COMBO"]))
          .min(1)
          .optional(),
        dryRun: z.boolean().optional(),
      },
    },
    (args) =>
      handle(() =>
        session.fixLint({
          ...(args.codes == null ? {} : {codes: args.codes}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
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
    "fb_explain_item",
    {
      title: "Explain an item against the filter",
      description:
        "Parse a Path of Exile item copy text and return the winning rule, its full rule text, style, and every later match returned by FilterSearch. Read-only.",
      inputSchema: {
        itemText: z.string().min(1),
        areaLevel: z.number().int().min(1).max(99).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.explainItem({
          itemText: args.itemText,
          ...(args.areaLevel == null ? {} : {areaLevel: args.areaLevel}),
        }),
      ),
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
    "fb_export_option_file",
    {
      title: "Export the option file",
      description:
        "Write the live customizer option file to a project-local .options file (filters/option-<timestamp>.options by default).",
      inputSchema: {path: z.string().min(1).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportOptionFile({
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_import_option_file",
    {
      title: "Import an option file",
      description:
        "Replace the customizer option file from a project-local .options file. This changes base customization data; the previous state is snapshotted and restored on failure. Requires expectedRevision and confirm: IMPORT.",
      inputSchema: {
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        confirm: z.enum(["IMPORT"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.importOptionFile({
          path: args.path,
          expectedRevision: args.expectedRevision,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_save_preset",
    {
      title: "Save the current changes as a module",
      description:
        "Save the current change groups as a user module/preset with a name, description, and tags. Requires expectedRevision and confirm: SAVE.",
      inputSchema: {
        name: z.string().min(1).max(100),
        description: z.string().max(5000).optional(),
        tags: z.array(z.number().int().min(0)).max(50).optional(),
        expectedRevision: z.string().min(1),
        confirm: z.enum(["SAVE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.savePreset({
          name: args.name,
          ...(args.description == null ? {} : {description: args.description}),
          ...(args.tags == null ? {} : {tags: args.tags}),
          expectedRevision: args.expectedRevision,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_delete_preset",
    {
      title: "Delete a saved module",
      description:
        "Delete a user module by id with a local confirmation. Requires expectedIterationCount and confirm: DELETE.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["DELETE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.deletePreset({
          presetId: args.presetId,
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_active_presets",
    {
      title: "List active/hidden modules",
      description:
        "List modules currently loaded in the working filter, split into visible (active), hidden, and all. Read-only.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listActivePresets()),
  );

  server.registerTool(
    "fb_reorder_presets",
    {
      title: "Reorder active modules",
      description:
        "Reorder loaded change groups. order must contain every active module id exactly once. Requires expectedRevision.",
      inputSchema: {
        order: z.array(z.string().min(1)).min(1).max(200),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.reorderPresets({
          order: args.order,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_hide_preset",
    {
      title: "Hide a loaded module",
      description:
        "Mark a loaded module hidden so its changes are excluded from the filter, then rebuild. Requires expectedRevision.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.setPresetHidden({
          presetId: args.presetId,
          hidden: true,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_unhide_preset",
    {
      title: "Unhide a loaded module",
      description:
        "Re-enable a hidden module and rebuild. Requires expectedRevision.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.setPresetHidden({
          presetId: args.presetId,
          hidden: false,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_update_preset_metadata",
    {
      title: "Update module metadata",
      description:
        "Rename a saved module, change its description/tags, or set public visibility without overwriting its content. Requires expectedIterationCount and confirm: UPDATE.",
      inputSchema: {
        presetId: z.string().min(1),
        displayName: z.string().min(1).max(100).optional(),
        description: z.string().max(5000).optional(),
        tags: z.array(z.number().int().min(0)).max(50).optional(),
        isPublic: z.boolean().optional(),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["UPDATE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.updatePresetMetadata({
          presetId: args.presetId,
          ...(args.displayName == null ? {} : {displayName: args.displayName}),
          ...(args.description == null ? {} : {description: args.description}),
          ...(args.tags == null ? {} : {tags: args.tags}),
          ...(args.isPublic == null ? {} : {isPublic: args.isPublic}),
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_publish_preset",
    {
      title: "Publish a module",
      description:
        "Set a saved module public. Requires expectedIterationCount and confirm: UPDATE.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["UPDATE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.updatePresetMetadata({
          presetId: args.presetId,
          isPublic: true,
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_unpublish_preset",
    {
      title: "Unpublish a module",
      description:
        "Set a saved module private. Requires expectedIterationCount and confirm: UPDATE.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["UPDATE"]),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.updatePresetMetadata({
          presetId: args.presetId,
          isPublic: false,
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_preset_sharing",
    {
      title: "Get a module sharing link",
      description: "Return FilterBlade's sharing URL for one saved module. Read-only.",
      inputSchema: {
        presetId: z.string().min(1),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.presetSharing(args.presetId)),
  );

  server.registerTool(
    "fb_list_presets",
    {
      title: "List modules/presets",
      description:
        "List FilterBlade modules for the current game. scope: official (default), public, or my. Returns saveStateName, name, author, views, tags, and description.",
      inputSchema: {
        scope: z.enum(["official", "public", "my"]).optional(),
        query: z.string().min(1).max(200).optional(),
        author: z.string().min(1).max(200).optional(),
        tags: z.array(z.string().min(1)).max(50).optional(),
        minViews: z.number().int().min(0).optional(),
        recentDays: z.number().int().min(0).max(3650).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.listPresets({
          ...(args.scope == null ? {} : {scope: args.scope}),
          ...(args.query == null ? {} : {query: args.query}),
          ...(args.author == null ? {} : {author: args.author}),
          ...(args.tags == null ? {} : {tags: args.tags}),
          ...(args.minViews == null ? {} : {minViews: args.minViews}),
          ...(args.recentDays == null ? {} : {recentDays: args.recentDays}),
          ...(args.limit == null ? {} : {limit: args.limit}),
          ...(args.offset == null ? {} : {offset: args.offset}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_public_filters",
    {
      title: "List public filters",
      description:
        "List public profile filters for the current game from FilterBlade's browse endpoint. Returns saveStateName, name, author, views, tags, and description.",
      inputSchema: {
        query: z.string().min(1).max(200).optional(),
        author: z.string().min(1).max(200).optional(),
        tags: z.array(z.string().min(1)).max(50).optional(),
        minViews: z.number().int().min(0).optional(),
        recentDays: z.number().int().min(0).max(3650).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.listPublicFilters({
          ...(args.query == null ? {} : {query: args.query}),
          ...(args.author == null ? {} : {author: args.author}),
          ...(args.tags == null ? {} : {tags: args.tags}),
          ...(args.minViews == null ? {} : {minViews: args.minViews}),
          ...(args.recentDays == null ? {} : {recentDays: args.recentDays}),
          ...(args.limit == null ? {} : {limit: args.limit}),
          ...(args.offset == null ? {} : {offset: args.offset}),
        }),
      ),
  );

  server.registerTool(
    "fb_load_public_filter",
    {
      title: "Load a public filter",
      description:
        "Load one public profile filter by saveStateName. Snapshots the previous state and requires expectedRevision.",
      inputSchema: {
        saveStateName: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.loadPublicFilter({
          saveStateName: args.saveStateName,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_apply_preset",
    {
      title: "Apply a module/preset",
      description:
        "Add one module to the loaded filter and apply it. Requires expectedRevision; the previous state is snapshotted and restored on failure.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.applyPreset({
          presetId: args.presetId,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_remove_preset",
    {
      title: "Remove a module/preset",
      description:
        "Remove one active module from the loaded filter and reapply the remaining changes. Requires expectedRevision.",
      inputSchema: {
        presetId: z.string().min(1),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.removePreset({
          presetId: args.presetId,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_custom_sounds",
    {
      title: "List custom sounds",
      description: "List custom sound files currently registered in the live FilterBlade session.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listCustomSounds()),
  );

  server.registerTool(
    "fb_upload_custom_sound",
    {
      title: "Upload a custom sound",
      description:
        "Register a base64-encoded sound file under a name with an extension. The data lives in the live page only; export it before reloading. Max ~9 MB decoded.",
      inputSchema: {
        name: z.string().min(1).max(200),
        base64: z.string().min(1),
        mime: z.string().min(1).max(100).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.uploadCustomSound({
          name: args.name,
          base64: args.base64,
          ...(args.mime == null ? {} : {mime: args.mime}),
        }),
      ),
  );

  server.registerTool(
    "fb_remove_custom_sound",
    {
      title: "Remove a custom sound",
      description: "Remove a custom sound by name from the live session.",
      inputSchema: {name: z.string().min(1).max(200)},
    },
    (args) => handle(() => session.removeCustomSound(args.name)),
  );

  server.registerTool(
    "fb_export_custom_sounds",
    {
      title: "Export custom sounds",
      description:
        "Write every custom sound with loaded data into a project-local directory (filters/sounds by default).",
      inputSchema: {path: z.string().min(1).optional()},
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportCustomSounds({
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_export_theme",
    {
      title: "Export a theme as JSON",
      description: "Write a theme's style values to a project-local JSON file.",
      inputSchema: {
        styleId: z.string().min(1),
        path: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportTheme({
          styleId: args.styleId,
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_import_theme",
    {
      title: "Import a theme from JSON",
      description:
        "Create a custom theme from a JSON file. dryRun validates the file without changing the filter. Requires expectedRevision.",
      inputSchema: {
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        name: z.string().min(1).max(60).optional(),
        dryRun: z.boolean().optional(),
      },
    },
    (args) =>
      handle(() =>
        session.importTheme({
          path: args.path,
          expectedRevision: args.expectedRevision,
          ...(args.name == null ? {} : {name: args.name}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_rule_templates",
    {
      title: "List rule templates",
      description:
        "List entry-builder templates accepted by fb_create_custom_rule, with key, name, priority, targets, waypoint group, and whether the template is internal (keys starting with ?). Read-only.",
      inputSchema: {
        query: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(500).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.listRuleTemplates({
          ...(args.query == null ? {} : {query: args.query}),
          ...(args.limit == null ? {} : {limit: args.limit}),
          ...(args.offset == null ? {} : {offset: args.offset}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_save_state_icons",
    {
      title: "List save-state icons",
      description: "List the icon file names available for saved filters/modules. Read-only.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listSaveStateIcons()),
  );

  server.registerTool(
    "fb_list_preset_tags",
    {
      title: "List module tags",
      description: "List FilterBlade module tags with numeric id, category, and admin-only flag. Read-only.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listPresetTags()),
  );

  server.registerTool(
    "fb_list_games",
    {
      title: "List games",
      description: "Report the current game and the supported game ids. Read-only.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listGames()),
  );

  server.registerTool(
    "fb_set_game",
    {
      title: "Switch game",
      description:
        "Switch the FilterBlade UI between Poe1 and Poe2 using its own game switch. This does not load a filter; load or reload one afterwards. Requires expectedRevision.",
      inputSchema: {
        game: z.enum(["Poe1", "Poe2"]),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.setGame({
          game: args.game,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_list_custom_themes",
    {
      title: "List custom themes",
      description:
        "Read custom themes created by the Theme editor with their colors, sounds, effects, minimap icons, and entry counts.",
      inputSchema: {},
      annotations: {readOnlyHint: true},
    },
    () => handle(() => session.listCustomThemes()),
  );

  server.registerTool(
    "fb_get_theme",
    {
      title: "Read a custom theme",
      description: "Read one custom theme by styleId or name.",
      inputSchema: {styleId: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getTheme(args.styleId)),
  );

  server.registerTool(
    "fb_create_theme",
    {
      title: "Create a custom theme",
      description:
        "Create a Theme-editor style with the given name. Names cannot contain underscores. Requires expectedRevision.",
      inputSchema: {
        name: z.string().min(1).max(60),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.createTheme({
          name: args.name,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_edit_theme",
    {
      title: "Edit a custom theme",
      description:
        "Set colors, font size, sound, effect, minimap, or disableDropSound on one custom theme. Built-in themes cannot be edited. Requires expectedRevision.",
      inputSchema: {
        styleId: z.string().min(1),
        style: themeStyleSchema,
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.editTheme({
          styleId: args.styleId,
          style: args.style,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_delete_theme",
    {
      title: "Delete a custom theme",
      description:
        "Delete an unused custom theme. Refuses while entries still use it. Requires expectedRevision and confirm: DELETE.",
      inputSchema: {
        styleId: z.string().min(1),
        confirm: z.enum(["DELETE"]),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.deleteTheme({
          styleId: args.styleId,
          confirm: args.confirm,
          expectedRevision: args.expectedRevision,
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_rename_theme",
    {
      title: "Rename an unused custom theme",
      description:
        "Rename a custom theme by copying it under a new name and deleting the old one. Refuses while entries still use it. Requires expectedRevision.",
      inputSchema: {
        styleId: z.string().min(1),
        name: z.string().min(1).max(60),
        expectedRevision: z.string().min(1),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.renameTheme({
          styleId: args.styleId,
          name: args.name,
          expectedRevision: args.expectedRevision,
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
    "fb_export_tier_list_csv",
    {
      title: "Export a tier list as CSV",
      description:
        "Write one tier list to a project-local CSV with baseType,tier,locked,entryId,ruleName. Uses filters/ by default.",
      inputSchema: {
        tierListId: entryIdInputSchema,
        path: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportTierListCsv({
          tierListId: args.tierListId,
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_import_tier_list_csv",
    {
      title: "Import a tier list from CSV",
      description:
        "Apply baseType,tier,locked rows to one tier list. Adds unknown bases, moves changed tiers, and updates locks. Supports dryRun and requires expectedRevision.",
      inputSchema: {
        tierListId: entryIdInputSchema,
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.importTierListCsv({
          tierListId: args.tierListId,
          path: args.path,
          expectedRevision: args.expectedRevision,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_export_btm_csv",
    {
      title: "Export a BTM as CSV",
      description:
        "Write one BTM's accepted assignments to a project-local CSV with baseType,tier,mode,locked. Uses filters/ by default.",
      inputSchema: {
        btmName: z.string().min(1),
        path: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportBtmCsv({
          btmName: args.btmName,
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_import_btm_csv",
    {
      title: "Import a BTM from CSV",
      description:
        "Apply baseType,tier,mode rows to one BTM. Adds unassigned bases and sets changed tiers/modes. Supports dryRun and requires expectedRevision.",
      inputSchema: {
        btmName: z.string().min(1),
        path: z.string().min(1),
        expectedRevision: z.string().min(1),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.importBtmCsv({
          btmName: args.btmName,
          path: args.path,
          expectedRevision: args.expectedRevision,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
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
      title: "Bulk edit custom rules",
      description:
        "Apply one condition set/remove, target-section, or priority operation to every matching loaded custom rule. Select by section, query, or entryIds; catalog rules are excluded. Requires expectedRevision and the filter loaded in Customize. Supports dryRun. Default limit 100, hard cap 500.",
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
    "fb_bulk_remove_custom_rules",
    {
      title: "Bulk remove custom rules",
      description:
        "Remove every matching loaded custom rule. Select by section, query, or entryIds; catalog rules are excluded. Requires expectedRevision. Supports dryRun. Default limit 100, hard cap 500.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        target: z.object({
          query: z.string().min(1).optional(),
          section: z.string().min(1).optional(),
          entryIds: z.array(z.union([z.string().min(1), z.number().int()])).min(1).max(500).optional(),
          includeInactive: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        }),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.bulkRemoveCustomRules({
          expectedRevision: args.expectedRevision,
          target: args.target,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_bulk_rename_custom_rules",
    {
      title: "Bulk rename custom rules",
      description:
        "Rename every matching loaded custom rule using a prefix, suffix, or find/replace. Select by section, query, or entryIds. Requires expectedRevision. Supports dryRun.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        target: z.object({
          query: z.string().min(1).optional(),
          section: z.string().min(1).optional(),
          entryIds: z.array(z.union([z.string().min(1), z.number().int()])).min(1).max(500).optional(),
          includeInactive: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        }),
        prefix: z.string().max(100).optional(),
        suffix: z.string().max(100).optional(),
        find: z.string().min(1).max(200).optional(),
        replace: z.string().max(200).optional(),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.bulkRenameCustomRules({
          expectedRevision: args.expectedRevision,
          target: args.target,
          ...(args.prefix == null ? {} : {prefix: args.prefix}),
          ...(args.suffix == null ? {} : {suffix: args.suffix}),
          ...(args.find == null ? {} : {find: args.find}),
          ...(args.replace == null ? {} : {replace: args.replace}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.idempotencyKey == null ? {} : {idempotencyKey: args.idempotencyKey}),
        }),
      ),
  );

  server.registerTool(
    "fb_bulk_clone_custom_rules",
    {
      title: "Bulk clone custom rules",
      description:
        "Clone each matching loaded custom rule a number of times, optionally into another section. Select by section, query, or entryIds. Requires expectedRevision. Supports dryRun.",
      inputSchema: {
        expectedRevision: z.string().min(1),
        target: z.object({
          query: z.string().min(1).optional(),
          section: z.string().min(1).optional(),
          entryIds: z.array(z.union([z.string().min(1), z.number().int()])).min(1).max(500).optional(),
          includeInactive: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        }),
        count: z.number().int().min(1).max(50).optional(),
        nameSuffix: z.string().max(100).optional(),
        targetWaypoint: z.string().min(1).optional(),
        dryRun: z.boolean().optional(),
        idempotencyKey: z.string().min(1).max(200).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.bulkCloneCustomRules({
          expectedRevision: args.expectedRevision,
          target: args.target,
          ...(args.count == null ? {} : {count: args.count}),
          ...(args.nameSuffix == null ? {} : {nameSuffix: args.nameSuffix}),
          ...(args.targetWaypoint == null ? {} : {targetWaypoint: args.targetWaypoint}),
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
    "fb_undo",
    {
      title: "Undo the last mutation",
      description:
        "Revert to the snapshot recorded before the last mutation. Uses a persistent local undo stack and clears redo. Requires expectedRevision.",
      inputSchema: {
        expectedRevision: z.string().min(1),
      },
    },
    (args) => handle(() => session.undo(args.expectedRevision)),
  );

  server.registerTool(
    "fb_redo",
    {
      title: "Redo the last undo",
      description:
        "Re-apply the state that the last fb_undo moved away from. Requires expectedRevision.",
      inputSchema: {
        expectedRevision: z.string().min(1),
      },
    },
    (args) => handle(() => session.redo(args.expectedRevision)),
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
    "fb_verify_exports",
    {
      title: "Verify exported files",
      description:
        "Recompile every strictness and compare it against the .filter files and manifest in outDir. Read-only; reports matched, missing, and mismatched files.",
      inputSchema: {
        outDir: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.verifyExports({
          ...(args.outDir == null ? {} : {outDir: args.outDir}),
          ...(args.name == null ? {} : {name: args.name}),
        }),
      ),
  );

  server.registerTool(
    "fb_validate_save_file",
    {
      title: "Validate a save file",
      description:
        "Parse a FilterBlade save file and report schema, filter version, game, base/change counts, and change-group count without loading it.",
      inputSchema: {
        path: z.string().min(1),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.validateSaveFile(args.path)),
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
    "fb_prune_snapshots",
    {
      title: "Prune snapshots",
      description:
        "Delete all but the newest N snapshots. Snapshots referenced by open operations are preserved. Supports dryRun.",
      inputSchema: {
        keep: z.number().int().min(1).max(200),
        dryRun: z.boolean().optional(),
      },
    },
    (args) =>
      handle(() =>
        session.pruneSnapshots({
          keep: args.keep,
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
        }),
      ),
  );

  server.registerTool(
    "fb_tag_snapshot",
    {
      title: "Tag a snapshot",
      description: "Update a snapshot's label so it is easy to find in fb_list_snapshots.",
      inputSchema: {
        snapshotId: z.string().min(1),
        label: z.string().min(1).max(200),
      },
    },
    (args) => handle(() => session.tagSnapshot(args.snapshotId, args.label)),
  );

  server.registerTool(
    "fb_restore_latest",
    {
      title: "Restore the newest snapshot",
      description: "Load the newest local snapshot after checking expectedRevision.",
      inputSchema: {
        expectedRevision: z.string().min(1),
      },
    },
    (args) => handle(() => session.restoreLatest(args.expectedRevision)),
  );

  server.registerTool(
    "fb_export_snapshot",
    {
      title: "Export a snapshot",
      description:
        "Write a local snapshot to a project-local .filterBladeSaveFile without loading it. Uses filters/ by default.",
      inputSchema: {
        snapshotId: z.string().min(1),
        path: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.exportSnapshot({
          snapshotId: args.snapshotId,
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
  );

  server.registerTool(
    "fb_get_rule_history",
    {
      title: "Read rule history",
      description:
        "Scan recent snapshots and return diffs that touched one entry. Read-only; the scan is capped and reports truncation.",
      inputSchema: {
        entryId: entryIdInputSchema,
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.getRuleHistory(String(args.entryId), args.limit)),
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
    "fb_my_filters_set_metadata",
    {
      title: "Edit cloud filter metadata",
      description:
        "Update description, tags, icon, or autoUpdate on a My Filters entry without changing its saved filter content. Requires expectedIterationCount and confirm: SAVE.",
      inputSchema: {
        saveStateName: z.string().min(1),
        description: z.string().nullable().optional(),
        tags: z.array(z.number().int().min(0)).max(50).optional(),
        icon: z.string().nullable().optional(),
        autoUpdate: z.string().nullable().optional(),
        expectedIterationCount: z.number().int().min(0),
        confirm: z.enum(["SAVE"]),
      },
    },
    (args) =>
      handle(() =>
        session.myFiltersSetMetadata({
          saveStateName: args.saveStateName,
          ...(args.description === undefined ? {} : {description: args.description}),
          ...(args.tags === undefined ? {} : {tags: args.tags}),
          ...(args.icon === undefined ? {} : {icon: args.icon}),
          ...(args.autoUpdate === undefined ? {} : {autoUpdate: args.autoUpdate}),
          expectedIterationCount: args.expectedIterationCount,
          confirm: args.confirm,
        }),
      ),
  );

  server.registerTool(
    "fb_my_filters_prune",
    {
      title: "Prune cloud filters",
      description:
        "Delete matching non-public My Filters entries with a local backup per entry. Filters by name prefix, age, and keep count; supports dryRun. Requires confirm: PRUNE when applying.",
      inputSchema: {
        namePrefix: z.string().min(1).max(200).optional(),
        olderThanDays: z.number().int().min(0).max(36500).optional(),
        keep: z.number().int().min(0).max(1000).optional(),
        includePublic: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        confirm: z.enum(["PRUNE"]).optional(),
      },
    },
    (args) =>
      handle(() =>
        session.myFiltersPrune({
          ...(args.namePrefix == null ? {} : {namePrefix: args.namePrefix}),
          ...(args.olderThanDays == null ? {} : {olderThanDays: args.olderThanDays}),
          ...(args.keep == null ? {} : {keep: args.keep}),
          ...(args.includePublic == null ? {} : {includePublic: args.includePublic}),
          ...(args.dryRun == null ? {} : {dryRun: args.dryRun}),
          ...(args.confirm == null ? {} : {confirm: args.confirm}),
        }),
      ),
  );

  server.registerTool(
    "fb_diff_cloud",
    {
      title: "Diff live filter against a cloud entry",
      description:
        "Compare the loaded filter with one My Filters cloud entry without loading it. Returns both revisions, structured changes, and a text diff.",
      inputSchema: {saveStateName: z.string().min(1)},
      annotations: {readOnlyHint: true},
    },
    (args) => handle(() => session.diffCloud(args.saveStateName)),
  );

  server.registerTool(
    "fb_my_filters_export",
    {
      title: "Export a cloud entry to a local save file",
      description:
        "Download one My Filters entry into a project-local .filterBladeSaveFile without loading it. Uses filters/ by default.",
      inputSchema: {
        saveStateName: z.string().min(1),
        path: z.string().min(1).optional(),
      },
      annotations: {readOnlyHint: true},
    },
    (args) =>
      handle(() =>
        session.myFiltersExport({
          saveStateName: args.saveStateName,
          ...(args.path == null ? {} : {path: args.path}),
        }),
      ),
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
