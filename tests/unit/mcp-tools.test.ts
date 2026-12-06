import test from "node:test";
import assert from "node:assert/strict";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {createServer, type ToolHooks} from "../../src/mcp/tools.js";
import type {FilterBladeSession} from "../../src/filterblade/session.js";

const expectedTools = [
  "fb_bulk_edit_custom_rules",
  "fb_bulk_edit_rules",
  "fb_apply_preset",
  "fb_create_filter",
  "fb_create_theme",
  "fb_delete_preset",
  "fb_delete_theme",
  "fb_diff",
  "fb_diff_cloud",
  "fb_diff_files",
  "fb_diff_live_file",
  "fb_doctor",
  "fb_edit_btm",
  "fb_edit_btm_layer",
  "fb_edit_custom_rule",
  "fb_edit_rules",
  "fb_edit_theme",
  "fb_edit_tier_list",
  "fb_edit_tier_structure",
  "fb_explain_item",
  "fb_export_all",
  "fb_find_base_type",
  "fb_fix_lint",
  "fb_export_btm_csv",
  "fb_export_custom_sounds",
  "fb_export_option_file",
  "fb_export_snapshot",
  "fb_export_strictness",
  "fb_export_theme",
  "fb_export_tier_list_csv",
  "fb_get_entry",
  "fb_get_custom_rule",
  "fb_get_filter_stats",
  "fb_get_operation",
  "fb_get_rule",
  "fb_get_rule_history",
  "fb_get_theme",
  "fb_get_btm",
  "fb_get_tier_list",
  "fb_import_filter",
  "fb_import_option_file",
  "fb_import_theme",
  "fb_import_btm_csv",
  "fb_import_tier_list_csv",
  "fb_lint_filter",
  "fb_list_appearance_options",
  "fb_list_btm",
  "fb_list_custom_rules",
  "fb_list_custom_sounds",
  "fb_list_custom_themes",
  "fb_list_entries",
  "fb_list_filter_bases",
  "fb_list_operations",
  "fb_list_presets",
  "fb_list_public_filters",
  "fb_list_rules",
  "fb_list_sections",
  "fb_list_snapshots",
  "fb_list_themes",
  "fb_list_tier_lists",
  "fb_load_state",
  "fb_load_public_filter",
  "fb_my_filters_delete",
  "fb_my_filters_duplicate",
  "fb_my_filters_export",
  "fb_my_filters_list",
  "fb_my_filters_prune",
  "fb_my_filters_load",
  "fb_my_filters_rename",
  "fb_my_filters_save",
  "fb_my_filters_set_metadata",
  "fb_my_filters_set_public",
  "fb_my_filters_sharing",
  "fb_navigate",
  "fb_open",
  "fb_prune_snapshots",
  "fb_preview_filter",
  "fb_recover_operation",
  "fb_redo",
  "fb_remove_custom_sound",
  "fb_remove_preset",
  "fb_rename_theme",
  "fb_resolve_entry",
  "fb_revert",
  "fb_restore_latest",
  "fb_save_preset",
  "fb_save_state",
  "fb_search_rules",
  "fb_self_test",
  "fb_set_strictness",
  "fb_set_theme",
  "fb_simulate",
  "fb_status",
  "fb_tag_snapshot",
  "fb_undo",
  "fb_upload_custom_sound",
  "fb_wait_operation",
  "fb_list_active_presets",
  "fb_reorder_presets",
  "fb_hide_preset",
  "fb_unhide_preset",
  "fb_update_preset_metadata",
  "fb_publish_preset",
  "fb_unpublish_preset",
  "fb_preset_sharing",
  "fb_list_rule_templates",
  "fb_bulk_remove_custom_rules",
  "fb_bulk_rename_custom_rules",
  "fb_bulk_clone_custom_rules",
  "fb_strictness_summary",
  "fb_compare_strictness",
  "fb_find_uncovered_base_types",
  "fb_coverage_report",
  "fb_suggest_contrast",
  "fb_list_save_state_icons",
  "fb_list_preset_tags",
  "fb_verify_exports",
  "fb_validate_save_file",
  "fb_list_games",
  "fb_set_game",
];

type Call = {method: string; args: unknown[]};

function fakeSession(): {session: FilterBladeSession; calls: Call[]} {
  const calls: Call[] = [];
  const status = {
    browser: "running" as const,
    port: 0,
    profile: "",
    loggedIn: true,
    userName: "tester",
    filterName: "Test Filter",
    strictness: "Regular",
    savedStrictness: "Regular",
    style: "Normal",
    changeCount: 0,
    saveLoaded: true,
    customizerLoaded: true,
    customRuleCount: 0,
    sectionCount: 0,
    revision: "sha256:test",
    savedRevision: null,
    unsavedChanges: false,
    appVersion: "test",
    filterVersion: "test",
    optionFileVersion: "test",
    fingerprint: "test",
    verified: true,
    multipleTabs: false,
    locatorStrategy: "exact",
    atRiskRules: [],
  };
  const base: Record<string, unknown> = {
    async status() {
      calls.push({method: "status", args: []});
      return status;
    },
    async myFiltersSave(...args: unknown[]) {
      calls.push({method: "myFiltersSave", args});
      return {saveStateName: "created-name", iterationCount: 0, revision: "sha256:cloud"};
    },
    async importFilter(input: unknown) {
      calls.push({method: "importFilter", args: [input]});
      return {
        path: "filters/import.filter",
        bytes: 100,
        filterName: "Custom",
        strictness: "Soft",
        entryCount: 2,
        warning: "custom base exposes only the Soft strictness; use fb_export_strictness",
        beforeRevision: "sha256:test",
        revision: "sha256:imported",
      };
    },
    async myFiltersDelete(...args: unknown[]) {
      calls.push({method: "myFiltersDelete", args});
      if (args[3] !== "DELETE") throw new Error("CONFIRM_REQUIRED");
      return {deleted: true, backupPath: "backup"};
    },
    async recoverOperation(...args: unknown[]) {
      calls.push({method: "recoverOperation", args});
      if (args[2] !== "RECOVER") throw new Error("CONFIRM_REQUIRED");
      return {ok: true};
    },
  };
  const proxy = new Proxy(base, {
    get(target, property, receiver) {
      if (property in target) return Reflect.get(target, property, receiver);
      if (typeof property === "symbol") return undefined;
      const method = String(property);
      return async (...args: unknown[]) => {
        calls.push({method, args});
        return {ok: true, method};
      };
    },
  });
  return {session: proxy as unknown as FilterBladeSession, calls};
}

async function withClient<T>(
  session: FilterBladeSession,
  fn: (client: Client) => Promise<T>,
  hooks?: ToolHooks,
): Promise<T> {
  const server = createServer(session, hooks);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: "mcp-tools-test", version: "0.0.0"});
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function firstText(result: unknown): string {
  const content = (result as {content?: Array<{type: string; text?: string}>}).content;
  assert.ok(Array.isArray(content) && content.length > 0);
  const text = content[0]?.text;
  assert.equal(typeof text, "string");
  return text as string;
}

test("registers every tool", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [...expectedTools].sort());
  });
});

test("fb_list_entries forwards the read filter", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_list_entries",
      arguments: {kind: "custom", limit: 5},
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "listEntries")?.args[0], {
      kind: "custom",
      limit: 5,
    });
  });
});

test("fb_list_custom_rules and fb_get_custom_rule forward reads", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const listed = await client.callTool({
      name: "fb_list_custom_rules",
      arguments: {query: "Ring"},
    });
    assert.equal((listed as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "listCustomRules")?.args, ["Ring"]);

    const detail = await client.callTool({
      name: "fb_get_custom_rule",
      arguments: {entryId: "?CustomRuleA"},
    });
    assert.equal((detail as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "getCustomRule")?.args, ["?CustomRuleA"]);
  });
});

test("fb_list_sections forwards the section read", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_list_sections", arguments: {}});
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.ok(calls.some((call) => call.method === "listSections"));
  });
});

test("fb_list_sections returns MCP isError for bridge errors", async () => {
  const session = {
    async listSections() {
      throw new Error("CUSTOMIZER_NOT_LOADED");
    },
  } as unknown as FilterBladeSession;
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_list_sections", arguments: {}});
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /CUSTOMIZER_NOT_LOADED/);
  });
});

test("fb_edit_custom_rule forwards metadata ops", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_custom_rule",
      arguments: {
        expectedRevision: `sha256:${"a".repeat(64)}`,
        dryRun: true,
        ops: [{entryId: "?CustomRuleA", op: "setPriority", priority: 5000}],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const call = calls.find((candidate) => candidate.method === "editCustomRule");
    assert.deepEqual(call?.args[0], {
      expectedRevision: `sha256:${"a".repeat(64)}`,
      dryRun: true,
      ops: [{entryId: "?CustomRuleA", op: "setPriority", priority: 5000}],
    });
  });
});

test("fb_list_operations reads without the browser", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_list_operations",
      arguments: {limit: 5},
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "listOperations")?.args, [5]);
  });
});

test("fb_recover_operation forwards the confirmed recovery", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const given = await client.callTool({
      name: "fb_recover_operation",
      arguments: {opId: "op-1", resolution: "rolled_back", confirm: "RECOVER"},
    });
    assert.equal((given as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "recoverOperation")?.args, [
      "op-1",
      "rolled_back",
      "RECOVER",
    ]);

    const blocked = await client.callTool({
      name: "fb_recover_operation",
      arguments: {opId: "op-1", resolution: "rolled_back", confirm: "NOPE"},
    });
    assert.equal((blocked as {isError?: boolean}).isError, true);
    assert.match(firstText(blocked), /CONFIRM_REQUIRED/);
  });
});

test("fb_edit_rules forwards an idempotency key", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_rules",
      arguments: {
        expectedRevision: "sha256:test",
        idempotencyKey: "key-1",
        edits: [{id: "Uniques Tier 1", visibility: "Hide"}],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.equal(
      (calls.find((call) => call.method === "editRules")?.args[0] as {idempotencyKey?: string}).idempotencyKey,
      "key-1",
    );
  });
});

test("fb_get_entry accepts a numeric entryId", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_get_entry", arguments: {entryId: 355}});
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((call) => call.method === "getEntry")?.args, [355]);
  });
});

test("fb_list_tier_lists and fb_get_tier_list forward reads", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const listed = await client.callTool({name: "fb_list_tier_lists", arguments: {}});
    assert.equal((listed as {isError?: boolean}).isError, undefined);
    const detail = await client.callTool({name: "fb_get_tier_list", arguments: {tierListId: 1000016}});
    assert.equal((detail as {isError?: boolean}).isError, undefined);
    const stringDetail = await client.callTool({name: "fb_get_tier_list", arguments: {tierListId: "1000016"}});
    assert.equal((stringDetail as {isError?: boolean}).isError, undefined);
    assert.ok(calls.some((call) => call.method === "listTierLists"));
    assert.deepEqual(
      calls.filter((call) => call.method === "getTierList").map((call) => call.args[0]),
      [1000016, "1000016"],
    );
  });
});

test("fb_list_btm and fb_get_btm forward reads", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const listed = await client.callTool({name: "fb_list_btm", arguments: {}});
    assert.equal((listed as {isError?: boolean}).isError, undefined);
    const detail = await client.callTool({name: "fb_get_btm", arguments: {btmName: "MasterBtmGear"}});
    assert.equal((detail as {isError?: boolean}).isError, undefined);
    assert.ok(calls.some((call) => call.method === "listBtm"));
    assert.deepEqual(calls.find((call) => call.method === "getBtm")?.args, ["MasterBtmGear", false]);
  });
});

test("fb_edit_btm forwards revision, ops, dryRun, and idempotency key", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_btm",
      arguments: {
        expectedRevision: "sha256:test",
        btmName: "MasterBtmGear",
        idempotencyKey: "btm-key-1",
        dryRun: true,
        ops: [
          {op: "set", baseType: "Pyrophyte Staff", tier: 2, mode: 2},
          {op: "clear", baseType: "Mageblood"},
        ],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const input = calls.find((call) => call.method === "editBtm")?.args[0] as {
      expectedRevision?: string;
      btmName?: string;
      idempotencyKey?: string;
      dryRun?: boolean;
      ops?: unknown[];
    };
    assert.equal(input.expectedRevision, "sha256:test");
    assert.equal(input.btmName, "MasterBtmGear");
    assert.equal(input.idempotencyKey, "btm-key-1");
    assert.equal(input.dryRun, true);
    assert.deepEqual(input.ops, [
      {op: "set", baseType: "Pyrophyte Staff", tier: 2, mode: 2},
      {op: "clear", baseType: "Mageblood"},
    ]);
  });
});

test("fb_edit_tier_list forwards tierListId, ops, dryRun, and idempotency key", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_tier_list",
      arguments: {
        expectedRevision: "sha256:test",
        tierListId: 1000016,
        idempotencyKey: "tier-key-1",
        dryRun: true,
        ops: [
          {op: "move", items: ["Ring"], targetEntryId: 357},
          {op: "add", items: ["Mageblood"], targetTier: "t2"},
          {op: "lock", items: ["Diamond"], locked: false},
        ],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const input = calls.find((call) => call.method === "editTierList")?.args[0] as {
      expectedRevision?: string;
      tierListId?: string | number;
      idempotencyKey?: string;
      dryRun?: boolean;
      ops?: unknown[];
    };
    assert.equal(input.expectedRevision, "sha256:test");
    assert.equal(input.tierListId, 1000016);
    assert.equal(input.idempotencyKey, "tier-key-1");
    assert.equal(input.dryRun, true);
    assert.deepEqual(input.ops, [
      {op: "move", items: ["Ring"], targetEntryId: 357},
      {op: "add", items: ["Mageblood"], targetTier: "t2"},
      {op: "lock", items: ["Diamond"], locked: false},
    ]);
  });
});

test("fb_edit_tier_structure forwards tierListId, ops, dryRun, and idempotency key", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_tier_structure",
      arguments: {
        expectedRevision: "sha256:test",
        tierListId: 1000016,
        idempotencyKey: "tier-structure-key-1",
        dryRun: true,
        ops: [
          {op: "addTier", name: "New Tier", builderName: "?UniquesNewTier"},
          {op: "renameTier", entryId: 355, name: "Renamed Tier"},
          {op: "removeTier", entryId: "?UniquesNewTierabc123"},
        ],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const input = calls.find((call) => call.method === "editTierStructure")?.args[0] as {
      expectedRevision?: string;
      tierListId?: string | number;
      idempotencyKey?: string;
      dryRun?: boolean;
      ops?: unknown[];
    };
    assert.equal(input.expectedRevision, "sha256:test");
    assert.equal(input.tierListId, 1000016);
    assert.equal(input.idempotencyKey, "tier-structure-key-1");
    assert.equal(input.dryRun, true);
    assert.deepEqual(input.ops, [
      {op: "addTier", name: "New Tier", builderName: "?UniquesNewTier"},
      {op: "renameTier", entryId: 355, name: "Renamed Tier"},
      {op: "removeTier", entryId: "?UniquesNewTierabc123"},
    ]);
  });
});

test("fb_list_appearance_options reads the appearance catalog", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_list_appearance_options", arguments: {}});
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.ok(calls.some((call) => call.method === "appearanceOptions"));
  });
});

test("fb_edit_rules forwards entryId and appearance fields", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_rules",
      arguments: {
        expectedRevision: "sha256:test",
        edits: [
          {
            entryId: 355,
            style: {
              sound: {ident: "PlayAlertSound", id: 6, volume: 154},
              effect: {color: "White", temp: true},
              minimap: {size: 2, color: "White", shape: "Circle"},
              disableDropSound: true,
              styleCombo: null,
            },
          },
        ],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const edit = (calls.find((call) => call.method === "editRules")?.args[0] as {
      edits: Array<Record<string, unknown>>;
    }).edits[0];
    assert.equal(edit?.entryId, 355);
    assert.deepEqual(edit?.style, {
      sound: {ident: "PlayAlertSound", id: 6, volume: 154},
      effect: {color: "White", temp: true},
      minimap: {size: 2, color: "White", shape: "Circle"},
      disableDropSound: true,
      styleCombo: null,
    });
  });
});

test("fb_edit_rules requires id or entryId on every edit", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_rules",
      arguments: {
        expectedRevision: "sha256:test",
        edits: [{style: {textColor: "rgb(1, 2, 3)"}}],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /id or entryId/);
  });
});

test("fb_edit_rules requires a style or visibility on every edit", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_edit_rules",
      arguments: {
        expectedRevision: "sha256:test",
        edits: [{id: "Uniques Tier 1"}],
      },
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /style or visibility/);
  });
});

test("fb_edit_rules requires expectedRevision", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_edit_rules", arguments: {edits: []}});
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /expectedRevision/);
  });
});

test("fb_bulk_edit_rules forwards the selector and style", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_bulk_edit_rules",
      arguments: {
        expectedRevision: "sha256:test",
        target: {tier: "t1", limit: 10},
        style: {textColor: "#ffffff"},
        detachStyleCombos: true,
        dryRun: true,
        idempotencyKey: "bulk-key",
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const call = calls.find((entry) => entry.method === "bulkEditRules");
    assert.deepEqual(call?.args[0], {
      expectedRevision: "sha256:test",
      target: {tier: "t1", limit: 10},
      style: {textColor: "#ffffff"},
      detachStyleCombos: true,
      dryRun: true,
      idempotencyKey: "bulk-key",
    });
  });
});

test("fb_bulk_edit_custom_rules forwards the condition", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_bulk_edit_custom_rules",
      arguments: {
        expectedRevision: "sha256:test",
        target: {section: "Gear"},
        condition: {op: "setCondition", ident: "Rarity", operator: "==", value: "Unique"},
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const call = calls.find((entry) => entry.method === "bulkEditCustomRules");
    assert.deepEqual(call?.args[0], {
      expectedRevision: "sha256:test",
      target: {section: "Gear"},
      condition: {op: "setCondition", ident: "Rarity", operator: "==", value: "Unique"},
    });
  });
});

test("fb_lint_filter forwards options", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_lint_filter",
      arguments: {maxLineLength: 300, maxIssues: 50},
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.deepEqual(calls.find((entry) => entry.method === "lintFilter")?.args[0], {
      maxLineLength: 300,
      maxIssues: 50,
    });
  });
});

test("My Filters sharing tools forward arguments", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({name: "fb_my_filters_sharing", arguments: {saveStateName: "saved"}});
    await client.callTool({
      name: "fb_my_filters_set_public",
      arguments: {
        saveStateName: "saved",
        isPublic: true,
        expectedRevision: "sha256:test",
        expectedIterationCount: 0,
        confirm: "PUBLISH",
      },
    });
    assert.deepEqual(calls.find((call) => call.method === "myFiltersSharing")?.args, ["saved"]);
    assert.deepEqual(calls.find((call) => call.method === "myFiltersSetPublic")?.args[0], {
      saveStateName: "saved",
      isPublic: true,
      expectedRevision: "sha256:test",
      expectedIterationCount: 0,
      confirm: "PUBLISH",
    });
  });
});

test("fb_import_filter forwards the path and confirmation", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({
      name: "fb_import_filter",
      arguments: {path: "filters/import.filter", expectedRevision: "sha256:test", confirm: "IMPORT"},
    });
    assert.deepEqual(calls.find((call) => call.method === "importFilter")?.args[0], {
      path: "filters/import.filter",
      expectedRevision: "sha256:test",
      confirm: "IMPORT",
    });
  });
});

test("fb_navigate forwards the screen", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({name: "fb_navigate", arguments: {screen: "customize"}});
    assert.deepEqual(calls.find((call) => call.method === "navigate")?.args, ["customize"]);
  });
});

test("strictness export and file diff forward their arguments", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({
      name: "fb_export_strictness",
      arguments: {strictness: "Strict", outDir: "exports", name: "Demo"},
    });
    await client.callTool({
      name: "fb_diff_files",
      arguments: {left: "state/a", right: "state/b"},
    });
    await client.callTool({
      name: "fb_diff_live_file",
      arguments: {path: "state/a"},
    });
    assert.deepEqual(calls.find((call) => call.method === "exportStrictness")?.args[0], {
      strictness: "Strict",
      outDir: "exports",
      name: "Demo",
    });
    assert.deepEqual(calls.find((call) => call.method === "diffFiles")?.args[0], {
      left: "state/a",
      right: "state/b",
    });
    assert.deepEqual(calls.find((call) => call.method === "diffLiveFile")?.args[0], {
      path: "state/a",
    });
  });
});

test("fb_simulate and fb_edit_btm_layer forward their arguments", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({
      name: "fb_simulate",
      arguments: {count: 25, seed: 7, areaLevel: 80, sections: ["Currency"], limit: 10},
    });
    await client.callTool({
      name: "fb_edit_btm_layer",
      arguments: {expectedRevision: "sha256:test", btmName: "MasterBtmGear", op: "reset", dryRun: true},
    });
    assert.deepEqual(calls.find((call) => call.method === "simulate")?.args[0], {
      count: 25,
      seed: 7,
      areaLevel: 80,
      sections: ["Currency"],
      limit: 10,
    });
    assert.deepEqual(calls.find((call) => call.method === "editBtmLayer")?.args[0], {
      expectedRevision: "sha256:test",
      btmName: "MasterBtmGear",
      op: "reset",
      dryRun: true,
    });
  });
});

test("theme and base tools forward their arguments", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({name: "fb_list_themes", arguments: {}});
    await client.callTool({
      name: "fb_set_theme",
      arguments: {expectedRevision: "sha256:test", theme: "DarkMode", dryRun: true},
    });
    await client.callTool({name: "fb_list_filter_bases", arguments: {}});
    await client.callTool({
      name: "fb_create_filter",
      arguments: {
        expectedRevision: "sha256:test",
        baseFilter: "NeverSink",
        strictness: "Strict",
        theme: "Normal",
        dryRun: true,
      },
    });
    const setTheme = calls.find((call) => call.method === "setTheme");
    assert.deepEqual(setTheme?.args[0], {
      expectedRevision: "sha256:test",
      theme: "DarkMode",
      dryRun: true,
    });
    const create = calls.find((call) => call.method === "createFilter");
    assert.deepEqual(create?.args[0], {
      expectedRevision: "sha256:test",
      baseFilter: "NeverSink",
      strictness: "Strict",
      theme: "Normal",
      dryRun: true,
    });
  });
});

test("My Filters rename and duplicate forward confirmations", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({
      name: "fb_my_filters_rename",
      arguments: {
        saveStateName: "cloud",
        newName: "New Name",
        expectedRevision: "sha256:test",
        expectedIterationCount: 3,
        confirm: "RENAME",
      },
    });
    await client.callTool({
      name: "fb_my_filters_duplicate",
      arguments: {
        name: "Copy",
        sourceSaveStateName: "cloud",
        expectedRevision: "sha256:test",
        confirm: "DUPLICATE",
      },
    });
    const rename = calls.find((call) => call.method === "myFiltersRename");
    assert.deepEqual(rename?.args, ["cloud", "New Name", "sha256:test", 3, undefined]);
    const duplicate = calls.find((call) => call.method === "myFiltersDuplicate");
    assert.deepEqual(duplicate?.args[0], {
      name: "Copy",
      sourceSaveStateName: "cloud",
      expectedRevision: "sha256:test",
      confirm: "DUPLICATE",
    });
  });
});

test("fb_status returns JSON text", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({name: "fb_status", arguments: {}});
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const parsed = JSON.parse(firstText(result)) as {filterName: string; revision: string};
    assert.equal(parsed.filterName, "Test Filter");
    assert.equal(parsed.revision, "sha256:test");
    assert.equal(calls.at(-1)?.method, "status");
  });
});

test("fb_my_filters_save passes create input through", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {
        mode: "create",
        name: "Test",
        expectedRevision: "sha256:test",
        confirm: "SAVE",
        idempotencyKey: "save-key",
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    const parsed = JSON.parse(firstText(result)) as {saveStateName: string; iterationCount: number};
    assert.equal(parsed.saveStateName, "created-name");
    assert.equal(parsed.iterationCount, 0);
    const call = calls.find((entry) => entry.method === "myFiltersSave");
    assert.deepEqual(call?.args[0], {
      mode: "create",
      name: "Test",
      expectedRevision: "sha256:test",
    });
    assert.equal(call?.args[1], "save-key");
  });
});

test("journaled state mutations forward idempotency keys", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({
      name: "fb_load_state",
      arguments: {path: "state/x.filterBladeSaveFile", expectedRevision: "sha256:test", idempotencyKey: "load-key"},
    });
    await client.callTool({
      name: "fb_revert",
      arguments: {snapshotId: "snap-1", expectedRevision: "sha256:test", idempotencyKey: "revert-key"},
    });
    await client.callTool({
      name: "fb_set_strictness",
      arguments: {level: "Soft", expectedRevision: "sha256:test", idempotencyKey: "strict-key"},
    });
    await client.callTool({
      name: "fb_export_all",
      arguments: {outDir: "exports", name: "Demo", idempotencyKey: "export-key"},
    });
    await client.callTool({
      name: "fb_my_filters_load",
      arguments: {
        saveStateName: "saved-1",
        expectedRevision: "sha256:test",
        expectedIterationCount: 0,
        idempotencyKey: "cloud-load-key",
      },
    });
    const byMethod = (method: string) => calls.find((call) => call.method === method);
    assert.equal(byMethod("loadState")?.args[2] && (byMethod("loadState")!.args[2] as {idempotencyKey: string}).idempotencyKey, "load-key");
    assert.equal(byMethod("revert")?.args[2], "revert-key");
    assert.equal(byMethod("setStrictness")?.args[2], "strict-key");
    assert.equal(byMethod("exportAll")?.args[1], "export-key");
    assert.equal(
      byMethod("myFiltersLoad")?.args[3] && (byMethod("myFiltersLoad")!.args[3] as {idempotencyKey: string}).idempotencyKey,
      "cloud-load-key",
    );
  });
});

test("async mutation tools start background operations", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const requests = [
      {
        name: "fb_load_state",
        arguments: {path: "state/x.filterBladeSaveFile", expectedRevision: "sha256:test", async: true},
      },
      {
        name: "fb_revert",
        arguments: {snapshotId: "snap-1", expectedRevision: "sha256:test", async: true},
      },
      {
        name: "fb_export_all",
        arguments: {outDir: "exports", name: "Demo", async: true},
      },
      {
        name: "fb_my_filters_load",
        arguments: {
          saveStateName: "saved-1",
          expectedRevision: "sha256:test",
          expectedIterationCount: 0,
          async: true,
        },
      },
    ];
    for (const request of requests) {
      const result = await client.callTool(request);
      assert.equal((result as {isError?: boolean}).isError, undefined);
    }
    for (const method of ["startLoadState", "startRevert", "startExportAll", "startMyFiltersLoad"]) {
      assert.ok(calls.some((call) => call.method === method), `missing ${method}`);
    }
    assert.deepEqual(calls.find((call) => call.method === "startLoadState")?.args[0], "state/x.filterBladeSaveFile");
    assert.deepEqual(calls.find((call) => call.method === "startLoadState")?.args[1], "sha256:test");
    assert.deepEqual(calls.find((call) => call.method === "startRevert")?.args[0], "snap-1");
    assert.deepEqual(calls.find((call) => call.method === "startExportAll")?.args[0], {
      outDir: "exports",
      name: "Demo",
    });
    assert.deepEqual(calls.find((call) => call.method === "startMyFiltersLoad")?.args[0], "saved-1");
    assert.deepEqual(calls.find((call) => call.method === "startMyFiltersLoad")?.args[2], 0);
    assert.equal(calls.some((call) => call.method === "loadState"), false);
    assert.equal(calls.some((call) => call.method === "revert"), false);
    assert.equal(calls.some((call) => call.method === "exportAll"), false);
    assert.equal(calls.some((call) => call.method === "myFiltersLoad"), false);
  });
});

test("operation tools read and wait by opId", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    await client.callTool({name: "fb_get_operation", arguments: {opId: "op-1"}});
    await client.callTool({
      name: "fb_wait_operation",
      arguments: {opId: "op-1", timeoutMs: 100, pollMs: 50},
    });
    assert.deepEqual(calls.find((call) => call.method === "getOperation")?.args, ["op-1"]);
    assert.deepEqual(calls.find((call) => call.method === "waitOperation")?.args, ["op-1", 100, 50]);
  });
});

test("fb_wait_operation does not block journal reads", async () => {
  const {session} = fakeSession();
  (session as unknown as {waitOperation: (opId: string) => Promise<unknown>}).waitOperation = async (opId) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return {opId, phase: "unknown", running: false};
  };
  await withClient(session, async (client) => {
    const waiting = client.callTool({
      name: "fb_wait_operation",
      arguments: {opId: "op-1", timeoutMs: 1_000},
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const started = Date.now();
    const read = await client.callTool({name: "fb_get_operation", arguments: {opId: "op-1"}});
    const elapsed = Date.now() - started;
    assert.equal((read as {isError?: boolean}).isError, undefined);
    assert.ok(elapsed < 200, `fb_get_operation was blocked for ${elapsed}ms`);
    await waiting;
  });
});

test("fb_my_filters_delete forwards an idempotency key", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_delete",
      arguments: {
        saveStateName: "saved-1",
        expectedRevision: "sha256:test",
        expectedIterationCount: 0,
        confirm: "DELETE",
        idempotencyKey: "delete-key",
      },
    });
    assert.equal((result as {isError?: boolean}).isError, undefined);
    assert.equal(calls.find((call) => call.method === "myFiltersDelete")?.args[4], "delete-key");
  });
});

test("fb_my_filters_save update requires saveStateName", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {mode: "update", name: "Test", expectedRevision: "sha256:test", confirm: "SAVE"},
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /saveStateName/);
  });
});

test("tool hooks surface DIALOG_BLOCKED as a warning on a successful call", async () => {
  const {session} = fakeSession();
  await withClient(
    session,
    async (client) => {
      const result = await client.callTool({name: "fb_status", arguments: {}});
      assert.equal((result as {isError?: boolean}).isError, undefined);
      const parsed = JSON.parse(firstText(result)) as {filterName: string; warnings: string[]};
      assert.equal(parsed.filterName, "Test Filter");
      assert.match(parsed.warnings.join("\n"), /DIALOG_BLOCKED/);
    },
    {
      onToolStart: () => undefined,
      onToolEnd: () => ({error: "DIALOG_BLOCKED: confirm: delete everything?"}),
    },
  );
});

test("DIALOG_BLOCKED keeps a committed mutation result and its id", async () => {
  const {session} = fakeSession();
  await withClient(
    session,
    async (client) => {
      const result = await client.callTool({
        name: "fb_edit_rules",
        arguments: {
          expectedRevision: "sha256:test",
          edits: [{id: "Uniques Tier 1", visibility: "Hide"}],
        },
      });
      assert.equal((result as {isError?: boolean}).isError, undefined);
      const parsed = JSON.parse(firstText(result)) as {ok: boolean; method: string; warnings: string[]};
      assert.equal(parsed.ok, true);
      assert.equal(parsed.method, "editRules");
      assert.match(parsed.warnings.join("\n"), /DIALOG_BLOCKED/);
    },
    {
      onToolStart: () => undefined,
      onToolEnd: () => ({error: "DIALOG_BLOCKED: confirm: delete everything?"}),
    },
  );
});

test("fb_my_filters_save requires the SAVE token", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {mode: "create", name: "Test", expectedRevision: "sha256:test"},
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /confirm/i);
    assert.equal(calls.some((call) => call.method === "myFiltersSave"), false);
  });
});

test("fb_my_filters_save requires PUBLISH for a public save", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const refused = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {
        mode: "create",
        name: "Test",
        expectedRevision: "sha256:test",
        isPublic: true,
        confirm: "SAVE",
      },
    });
    assert.equal((refused as {isError?: boolean}).isError, true);
    assert.match(firstText(refused), /CONFIRM_REQUIRED: expected PUBLISH/);
    assert.equal(calls.some((call) => call.method === "myFiltersSave"), false);

    const accepted = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {
        mode: "create",
        name: "Test",
        expectedRevision: "sha256:test",
        isPublic: true,
        confirm: "PUBLISH",
      },
    });
    assert.equal((accepted as {isError?: boolean}).isError, undefined);
    assert.equal(calls.find((call) => call.method === "myFiltersSave")?.args[0]?.hasOwnProperty("confirm"), false);
  });
});

test("fb_my_filters_save rejects PUBLISH for a private save", async () => {
  const {session, calls} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_save",
      arguments: {
        mode: "create",
        name: "Test",
        expectedRevision: "sha256:test",
        confirm: "PUBLISH",
      },
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /CONFIRM_REQUIRED: expected SAVE/);
    assert.equal(calls.some((call) => call.method === "myFiltersSave"), false);
  });
});

test("fb_my_filters_delete requires the DELETE token", async () => {
  const {session} = fakeSession();
  await withClient(session, async (client) => {
    const result = await client.callTool({
      name: "fb_my_filters_delete",
      arguments: {
        saveStateName: "saved-1",
        expectedRevision: "sha256:test",
        expectedIterationCount: 0,
        confirm: "yes",
      },
    });
    assert.equal((result as {isError?: boolean}).isError, true);
    assert.match(firstText(result), /CONFIRM_REQUIRED/);
  });
});
