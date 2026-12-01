# Stage D1 — Custom Rule and Section Reads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add revision-bound, read-only views of the loaded filter's custom rules and sections, with an explicit loaded-Customize precondition and loaded-state status fields.

**Architecture:** The bridge reads the live loaded filter model (`filterData.filterEntries`, `filterData.waypoints`) and reuses the existing `entrySummary`/`entryConditions` read path. No mutations, snapshots, or journal entries. The session exposes three read methods; MCP registers three read-only tools. `fb_status` reports loaded state and counts.

**Tech Stack:** TypeScript, Node test runner, MCP SDK, Zod, Chrome DevTools Protocol, FilterBlade page globals (`gFilterBlade.filterData`, `changeStorage`, `customizeTree`).

**Spec:** `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md` (D1 only).

## Global Constraints

- D1 is read-only. No writes, snapshots, `state/current` changes, or journal entries.
- Every new read requires `changeStorage.getCurrentlyLoadedSaveState()` to be non-null. Otherwise return `CUSTOMIZER_NOT_LOADED` with `{saveLoaded, customizerLoaded}` details.
- Do not auto-load the filter. The user opens Customize or loads the filter first.
- Custom-rule list excludes `frozen === true` templates, `entryKind === "tier"`, `entryKind === "section"`, filler, and comment entries. Only `entryKind === "custom"` with `frozen !== true`.
- Conditions preserve duplicate idents. Each condition exposes `ident`, `lineIndex` (read/debug index in the ident list), `identIndex` (the app's `identifier.index` occurrence), `kind`, `operator`, and `value`.
- Sections are canonical `FilterWaypoint` records. Section `Comment` entries without a waypoint are returned separately as `orphans`.
- Bridge version starts at `31` for this slice and increments for each bridge-source commit: Task 1 `v31`, Task 2 `v32`, Task 3 `v33`, post-review shape fix `v34`, coverage/style hardening `v35`. The final D1 bridge is `v35`.
- Tool count rises from 31 to 34: `fb_list_custom_rules`, `fb_get_custom_rule`, `fb_list_sections`.
- Update README, skill, gap report, stdio tests, and unit tool lists in the same task that adds each tool.
- Use the existing bridge/session/MCP patterns and `entryIdInputSchema`.
- Do not change C2 tiering/BTM behavior or existing `fb_list_entries`/`fb_get_entry` output beyond additive fields.

## Review Focus

- Loaded-state false positives: a status with `saveLoaded: true` while `filterEntries` contains only frozen templates, or a read that succeeds while the save is not loaded.
- Duplicate condition indexing: two `HasExplicitMod` lines must not collapse into one; `identIndex` 1/2 and the corresponding operators/values must pair correctly.
- Template/tier leakage: frozen `?NameCollision`, tier `?TierRuleANewTier`, and hidden tier entries must not appear in `fb_list_custom_rules`.
- Section canonicalization: `c0.start`/`c4.gear` waypoints resolve, and an orphan section comment is returned only under `orphans`.
- Tool count/docs consistency: every new tool is registered, annotated read-only, counted, and documented; reads never create operation records.

---

### Task 1: Loaded state, status counts, and fake-app foundation

**Files:**
- Modify: `src/filterblade/types.ts` (`Status`)
- Modify: `src/filterblade/bridgeSource.ts` (version, `loadedState`, `requireLoaded`, `isCustomRule`, `status`)
- Modify: `tests/contract/fake-app/index.html` (loaded flag, entry fixtures, waypoints)
- Modify: `tests/unit/mcp-tools.test.ts` (fake `Status` fields)
- Test: `tests/contract/custom-rules.test.ts` (new)

**Interfaces:**
- Produces: `Status.saveLoaded: boolean`, `Status.customizerLoaded: boolean`, `Status.customRuleCount: number`, `Status.sectionCount: number`.
- Produces bridge helpers `loadedState(f)`, `requireLoaded(f)`, `isCustomRule(entry)`.
- Produces bridge version `31`, global `__fbBridge_v31`.

- [x] **Step 1: Write the failing loaded-state contract test**

Create `tests/contract/custom-rules.test.ts` using the harness from `tests/contract/tier-write.test.ts` (launch fake app, CDP, inject `Bridge`, `FilterBladeSession`). Add:

```ts
await t.test("reports loaded state and loaded counts", async () => {
  const status = await session.status();
  assert.equal(status.saveLoaded, true);
  assert.equal(status.customizerLoaded, true);
  assert.equal(status.customRuleCount, 2);
  assert.equal(status.sectionCount, 2);

  await cdp!.evaluate("window.__testState.saveLoaded = false");
  try {
    const unloaded = await session.status();
    assert.equal(unloaded.saveLoaded, false);
    assert.equal(unloaded.customRuleCount, 0);
    assert.equal(unloaded.sectionCount, 0);
  } finally {
    await cdp!.evaluate("window.__testState.saveLoaded = true");
  }
});
```

- [x] **Step 2: Run the test and verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts`
Expected: FAIL because `saveLoaded`/`customizerLoaded`/counts are undefined.

- [x] **Step 3: Add the status fields and loaded-state helpers**

In `src/filterblade/types.ts`, add to `Status`:

```ts
saveLoaded: boolean;
customizerLoaded: boolean;
customRuleCount: number;
sectionCount: number;
```

In `bridgeSource.ts`:

```ts
function loadedState(f) {
  const save = f && f.changeStorage && typeof f.changeStorage.getCurrentlyLoadedSaveState === "function"
    ? f.changeStorage.getCurrentlyLoadedSaveState()
    : null;
  return {
    saveLoaded: !!save,
    customizerLoaded: !!(f && f.customizeTree && f.customizeTree.isLoaded)
  };
}

function requireLoaded(f) {
  const state = loadedState(f);
  if (state.saveLoaded) return null;
  return {error: {code: "CUSTOMIZER_NOT_LOADED", details: state}};
}

function isCustomRule(entry) {
  return !!entry && entryKind(entry) === "custom" && entry.frozen !== true;
}
```

In `status()`, add:

```ts
const loaded = loadedState(f);
const entries = loaded.saveLoaded && f.filterData && Array.isArray(f.filterData.filterEntries)
  ? f.filterData.filterEntries
  : [];
const waypoints = loaded.saveLoaded && f.filterData && f.filterData.waypoints
  ? (Array.isArray(f.filterData.waypoints.list)
      ? f.filterData.waypoints.list
      : Object.values(f.filterData.waypoints.lookUp || {}))
  : [];
return {
  ...,
  saveLoaded: loaded.saveLoaded,
  customizerLoaded: loaded.customizerLoaded,
  customRuleCount: entries.filter(isCustomRule).length,
  sectionCount: waypoints.length
};
```

Bump `BRIDGE_VERSION` to `31`, `BRIDGE_GLOBAL` to `__fbBridge_v31`, and the window assignment to `window.__fbBridge_v31 = bridge;`.

- [x] **Step 4: Add the fake-app foundation**

In `tests/contract/fake-app/index.html`:

1. Add `saveLoaded: true` to `window.__testState`.
2. Extend `makeEntry` with `frozen: config.frozen ?? false`, `parentEntryBuilder: config.parentEntryBuilder ?? null`, and `isSectionEntry: () => config.section === true ? (config.sectionTags ?? ["", "", ""]) : false`.
3. Give `?CustomRuleA` a parent builder:

```js
parentEntryBuilder: {
  name: "?CCustomRule",
  tierListGroup: 1000095,
  getCurrentWaypointIDforCustomRule: () => "c4.gear"
},
```

4. Mark `?NameCollision` with `frozen: true`.
5. Mark `c0.start` and `c4.gear` with `section: true` and `sectionTags: ["Start", "c0", "st"]` / `["Gear", "c4", "ge"]`.
6. Add `waypoints` to `filterData`:

```js
waypoints: {
  list: [
    {id: "c0.start", name: "Start", shortName: "Start", internalOrder: 1, entry: startSectionEntry},
    {id: "c4.gear", name: "Gear", shortName: "Gear", internalOrder: 2, entry: gearSectionEntry}
  ],
  lookUp: {
    "c0.start": {id: "c0.start", name: "Start", shortName: "Start", internalOrder: 1, entry: startSectionEntry},
    "c4.gear": {id: "c4.gear", name: "Gear", shortName: "Gear", internalOrder: 2, entry: gearSectionEntry}
  },
  getByID(id) { return this.lookUp[id] ?? null; }
},
```
`entry` is a live `FilterEntry` object. Keep at least one string-entry waypoint and one
`comment:`-backed waypoint in the fixtures so both shapes stay covered.

7. Replace `getCurrentlyLoadedSaveState` with:

```js
getCurrentlyLoadedSaveState: function () {
  return window.__testState.saveLoaded ? saveState : null;
},
setCurrentlyActiveSaveState: function (value) {
  window.__testState.saveLoaded = value != null;
},
```

8. In `handleCustomFile`, set `window.__testState.saveLoaded = true` after `saveState = JSON.parse(raw);`.
9. Add `isLoaded: true` to `customizeTree`.
10. Add the four new fields to the fake `Status` literal in `tests/unit/mcp-tools.test.ts` with `true`, `true`, `0`, `0`.

- [x] **Step 5: Run the test and verify it passes**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts`
Expected: PASS (1 test).

Then run: `npm.cmd run build` and `npm.cmd run test:unit`
Expected: both pass.

- [x] **Step 6: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/bridgeSource.ts tests/contract/fake-app/index.html tests/contract/custom-rules.test.ts tests/unit/mcp-tools.test.ts
git commit -m "feat: add loaded filter status"
```

---

### Task 2: Custom-rule list and get reads

**Files:**
- Modify: `src/filterblade/types.ts` (custom-rule read types)
- Modify: `src/filterblade/bridgeSource.ts` (`conditionKind`, `entryConditions`, `listCustomRules`, `getCustomRule`)
- Modify: `src/filterblade/session.ts` (read methods)
- Modify: `src/mcp/tools.ts` (two tools)
- Modify: `tests/contract/custom-rules.test.ts`
- Modify: `tests/unit/mcp-tools.test.ts`
- Modify: `tests/contract/mcp-stdio.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`

**Interfaces:**
- Produces: `CustomRuleConditionKind`, `CustomRuleCondition`, `CustomRuleSummary`, `CustomRuleDetails`, `CustomRulesResult`.
- Produces bridge `listCustomRules(query?)`, `getCustomRule(entryId)`.
- Produces session `listCustomRules(query?)`, `getCustomRule(entryId)`.
- Produces tools `fb_list_custom_rules` and `fb_get_custom_rule` (33 tools).

- [x] **Step 1: Write failing list/get tests**

Add to `tests/contract/custom-rules.test.ts`:

```ts
await cdp!.evaluate("window.__seedTarget('?CustomRuleA', 'c4.gear')");

await t.test("lists ready custom rules and excludes templates and tiers", async () => {
  const result = await bridge.call<any>("listCustomRules", [null]);
  assert.match(result.revision, /^sha256:/);
  assert.deepEqual(result.rules.map((rule: any) => rule.entryId), ["?CustomRuleA", "?CustomRuleB"]);
  const rule = result.rules.find((candidate: any) => candidate.entryId === "?CustomRuleA");
  assert.equal(rule.name, "Shared Name");
  assert.equal(rule.active, true);
  assert.equal(rule.frozen, false);
  assert.equal(rule.priority, 6000);
  assert.equal(rule.targetWaypoint, "c4.gear");
  assert.equal(rule.targetSection, "Gear");
  assert.equal(rule.builderName, "?CCustomRule");
  assert.equal(rule.tierListGroup, 1000095);
  assert.equal(rule.conditionCount, 3);
  assert.equal(result.rules.some((candidate: any) => candidate.entryId === "?NameCollision"), false);
  assert.equal(result.rules.some((candidate: any) => candidate.entryId === "?TierRuleANewTier"), false);
  const filtered = await bridge.call<any>("listCustomRules", ["?CustomRuleB"]);
  assert.deepEqual(filtered.rules.map((candidate: any) => candidate.entryId), ["?CustomRuleB"]);
});

await t.test("returns duplicate conditions with stable indexes", async () => {
  const detail = await bridge.call<any>("getCustomRule", ["?CustomRuleA"]);
  const mods = detail.conditions.filter((condition: any) => condition.ident === "HasExplicitMod");
  assert.equal(mods.length, 2);
  assert.deepEqual(mods.map((condition: any) => condition.identIndex), [1, 2]);
  assert.deepEqual(mods.map((condition: any) => condition.lineIndex), [2, 3]);
  assert.deepEqual(mods.map((condition: any) => condition.operator), [[">=", 2], [">=", 1]]);
  assert.deepEqual(mods.map((condition: any) => condition.value), [["of War"], ["of Fury"]]);
  assert.ok(detail.conditions.every((condition: any) => condition.kind === "condition"));
  assert.ok(!detail.conditions.some((condition: any) => condition.ident === "SetTextColor"));
  assert.equal(detail.targetWaypoint, "c4.gear");
  assert.equal(detail.targetSection, "Gear");
  assert.equal(detail.priority, 6000);
  assert.equal(detail.styleCombo, "style_1");
  assert.match(detail.raw, /# FilterBlade: Conditional Entry/);
});

await t.test("rejects missing, frozen, and unloaded custom rules", async () => {
  const missing = await bridge.call<any>("getCustomRule", ["?Nope"]);
  assert.equal(missing.error.code, "CUSTOM_RULE_NOT_FOUND");
  const frozen = await bridge.call<any>("getCustomRule", ["?NameCollision"]);
  assert.equal(frozen.error.code, "CUSTOM_RULE_NOT_EDITABLE");
  await cdp!.evaluate("window.__testState.saveLoaded = false");
  try {
    const list = await bridge.call<any>("listCustomRules", [null]);
    assert.equal(list.error.code, "CUSTOMIZER_NOT_LOADED");
    const get = await bridge.call<any>("getCustomRule", ["?CustomRuleA"]);
    assert.equal(get.error.code, "CUSTOMIZER_NOT_LOADED");
  } finally {
    await cdp!.evaluate("window.__testState.saveLoaded = true");
  }
});
```

- [x] **Step 2: Run the tests and verify they fail**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts`
Expected: FAIL with missing `listCustomRules`/`getCustomRule`.

- [x] **Step 3: Add the read types**

In `src/filterblade/types.ts`:

```ts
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

export type CustomRulesResult = {
  revision: string;
  rules: CustomRuleSummary[];
};
```

- [x] **Step 4: Implement the bridge reads**

In `bridgeSource.ts`:

1. Add `conditionKind(ident)`:
   - `metadata` for `Target`, `CustomUserEntryDisplayName`, `ConditionalEntryPriorityIndex`.
   - `style` for `ShowHide`, `Set*`, `Play*`, `MinimapIcon`, `DisableDropSound`.
   - `action` for `Continue`.
   - `condition` otherwise.
2. Update `entryConditions(entry)` to loop `idents` with an index and push `lineIndex`, `identIndex: occurrence`, and `kind`. Keep excluding Show/Hide and appearance idents.
3. Add `customRuleSummary(entry, order, deltas, sections, targets)`:
   - call `entrySummary(entry, order, deltas, sections)`.
   - `builder = entry.parentEntryBuilder || entry.entryBuilder || null`.
   - `targetWaypoint = builder && typeof builder.getCurrentWaypointIDforCustomRule === "function"
       ? builder.getCurrentWaypointIDforCustomRule(entry.entryId)
       : targets.get(String(entry.entryId)) ?? null`.
   - `targetSection = targetWaypoint && f.filterData.waypoints && f.filterData.waypoints.getByID
       ? (f.filterData.waypoints.getByID(targetWaypoint)?.name ?? null)
       : null`.
   - `builderName = builder && builder.name ? String(builder.name) : null`.
   - `tierListGroup = builder && builder.tierListGroup != null ? builder.tierListGroup : null`.
   - `conditionCount = entryConditions(entry).filter((condition) => condition.kind === "condition").length`.
   - return `{...summary, frozen: isFrozen(entry), builderName, tierListGroup, targetWaypoint, targetSection, conditionCount}`.
4. Add `listCustomRules(query)`:
   - `const f = app(); const gate = requireLoaded(f); if (gate) return gate;`
   - `const save = f.changeStorage.getAutoSave(); const revision = await sha256(canonicalJson(save));`
   - `targets = targetMap(save); sections = sectionMap(f.filterData.filterEntries, targets); deltas = deltaKeys(save);`
   - `rules = f.filterData.filterEntries.filter(isCustomRule).map((entry, order) => customRuleSummary(...))`.
   - If `query`, filter case-insensitively on `name`/`entryId`.
   - return `{revision, rules}`.
5. Add `getCustomRule(entryId)`:
   - gate; find by String; if absent return `{error:{code:"CUSTOM_RULE_NOT_FOUND", details:{entryId}}}`.
   - if not `isCustomRule(entry)` return `{error:{code:"CUSTOM_RULE_NOT_EDITABLE", details:{entryId, kind: entryKind(entry), frozen: entry.frozen === true}}}`.
   - `summary = customRuleSummary(...)`, `all = entryConditions(entry)`, `conditions = all.filter(c => c.kind === "condition")`, `actions = all.filter(c => c.kind === "action")`, `raw = safe compileFullText`.
   - return `{revision, ...summary, conditions, actions, raw}`.
6. Use `targetMap`/`sectionMap`/`deltaKeys` already defined.
7. Bump `BRIDGE_VERSION` to `32`, `BRIDGE_GLOBAL` to `__fbBridge_v32`, and the window assignment to `window.__fbBridge_v32 = bridge;` so a page already carrying v31 re-injects the new source.

- [x] **Step 5: Add session and MCP tools**

In `session.ts`:

```ts
async listCustomRules(query?: string): Promise<CustomRulesResult> {
  return this.bridge.call<CustomRulesResult>("listCustomRules", [query ?? null]);
}

async getCustomRule(entryId: string): Promise<CustomRuleDetails> {
  return this.bridge.call<CustomRuleDetails>("getCustomRule", [String(entryId)]);
}
```

In `mcp/tools.ts`, register `fb_list_custom_rules` and `fb_get_custom_rule` as read-only tools. Use `entryIdInputSchema` for `entryId`; use `z.string().min(1).max(200).optional()` for `query`. Descriptions must mention the loaded-Customize precondition and duplicate-condition indexes.

- [x] **Step 6: Update tests, tool count, and docs**

- `tests/unit/mcp-tools.test.ts`: add both tools to `expectedTools`; add forwarding tests that assert `bridge.call("listCustomRules", [query])` and `bridge.call("getCustomRule", ["?CustomRuleA"])`. The fake `Status` already has the new fields from Task 1.
- `tests/contract/mcp-stdio.test.ts`: count 33; assert both tool names.
- `README.md`: add two rows to the tool table; update "registers 31 tools" to 33; mention D1 read-only custom rules/sections.
- `skill/SKILL.md` and `.opencode/skills/poe2-lootfilter/SKILL.md`: add the two tools to the 33-tool list and a short custom-rule read workflow with `CUSTOMIZER_NOT_LOADED`.

- [x] **Step 7: Run the tests and verify they pass**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts tests/contract/mcp-stdio.test.ts`
Expected: PASS.
Run: `npm.cmd run test:unit`
Expected: PASS.
Run: `npm.cmd run build`
Expected: PASS.

- [x] **Step 8: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/bridgeSource.ts src/filterblade/session.ts src/mcp/tools.ts tests/contract/custom-rules.test.ts tests/contract/mcp-stdio.test.ts tests/unit/mcp-tools.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md
git commit -m "feat: add custom rule reads"
```

---

### Task 3: Section list reads

**Files:**
- Modify: `src/filterblade/types.ts` (`SectionSummary`, `SectionsResult`)
- Modify: `src/filterblade/bridgeSource.ts` (`listSections`)
- Modify: `src/filterblade/session.ts` (`listSections`)
- Modify: `src/mcp/tools.ts` (`fb_list_sections`)
- Modify: `tests/contract/custom-rules.test.ts`
- Modify: `tests/contract/fake-app/index.html` (orphan helper)
- Modify: `tests/unit/mcp-tools.test.ts`, `tests/contract/mcp-stdio.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`

**Interfaces:**
- Produces: `SectionSummary`, `SectionsResult`.
- Produces bridge/session `listSections()`.
- Produces tool `fb_list_sections` (34 tools).

- [x] **Step 1: Write failing section tests**

Add to `tests/contract/custom-rules.test.ts`:

```ts
await t.test("lists waypoint sections and separates orphan comments", async () => {
  const result = await bridge.call<any>("listSections");
  assert.match(result.revision, /^sha256:/);
  assert.equal(result.sections.length, 2);
  const gear = result.sections.find((section: any) => section.id === "c4.gear");
  assert.deepEqual(gear, {
    id: "c4.gear",
    name: "Gear",
    shortName: "Gear",
    internalOrder: 2,
    entryId: "c4.gear",
    tags: ["Gear", "c4", "ge"]
  });
  assert.deepEqual(result.orphans, []);

  await cdp!.evaluate("window.__addOrphanSection()");
  try {
    const withOrphan = await bridge.call<any>("listSections");
    assert.equal(withOrphan.sections.length, 2);
    assert.equal(withOrphan.orphans.length, 1);
    assert.equal(withOrphan.orphans[0].entryId, "c9.orphan");
    assert.deepEqual(withOrphan.orphans[0].tags, ["Orphan", "c9", "or"]);
  } finally {
    await cdp!.evaluate("window.__removeOrphanSection()");
  }

  const unloaded = await (async () => {
    await cdp!.evaluate("window.__testState.saveLoaded = false");
    try { return await bridge.call<any>("listSections"); }
    finally { await cdp!.evaluate("window.__testState.saveLoaded = true"); }
  })();
  assert.equal(unloaded.error.code, "CUSTOMIZER_NOT_LOADED");
});
```

- [x] **Step 2: Run the test and verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts`
Expected: FAIL with missing `listSections`.

- [x] **Step 3: Add the section types and bridge read**

In `src/filterblade/types.ts`:

```ts
export type SectionSummary = {
  id: string;
  name: string;
  shortName: string;
  internalOrder: number | null;
  entryId: string | null;
  tags: string[] | null;
};

export type SectionsResult = {
  revision: string;
  sections: SectionSummary[];
  orphans: SectionSummary[];
};
```

In `bridgeSource.ts`, add `listSections()`. It uses the `waypointEntryId` and `sectionTagsOf`
helpers, which accept either a live `FilterEntry` object or a string ID and read tags safely:

```ts
async listSections() {
  const f = app();
  const gate = requireLoaded(f);
  if (gate) return gate;
  const save = f.changeStorage.getAutoSave();
  const revision = await sha256(canonicalJson(save));
  const waypoints = f.filterData.waypoints;
  const list = waypoints
    ? (Array.isArray(waypoints.list) ? waypoints.list : Object.values(waypoints.lookUp || {}))
    : [];
  const waypointByEntry = new Map();
  const sections = list.map((waypoint) => {
    const entryId = waypointEntryId(waypoint);
    if (entryId) waypointByEntry.set(entryId, waypoint);
    const entry = waypoint && waypoint.entry && typeof waypoint.entry === "object"
      ? waypoint.entry
      : (entryId
          ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === entryId)
          : null);
    return {
      id: String(waypoint.id),
      name: String(waypoint.name ?? ""),
      shortName: String(waypoint.shortName ?? ""),
      internalOrder: waypoint.internalOrder == null ? null : Number(waypoint.internalOrder),
      entryId,
      tags: sectionTagsOf(entry)
    };
  });
  const orphans = f.filterData.filterEntries
    .filter((entry) => {
      const tags = sectionTagsOf(entry);
      return tags != null && !waypointByEntry.has(String(entry.entryId));
    })
    .map((entry) => {
      const tags = sectionTagsOf(entry);
      return {
        id: String(entry.entryId),
        name: displayNameOf(entry) || (tags && tags[0] ? tags[0] : ""),
        shortName: "",
        internalOrder: null,
        entryId: String(entry.entryId),
        tags
      };
    });
  return {revision, sections, orphans};
}
```

7. Bump `BRIDGE_VERSION` to `33`, `BRIDGE_GLOBAL` to `__fbBridge_v33`, and the window assignment to `window.__fbBridge_v33 = bridge;`.

- [x] **Step 4: Add session, MCP tool, fake orphan helper, tests, docs**

- `session.listSections()` calls `this.bridge.call<SectionsResult>("listSections")`.
- Register `fb_list_sections` as a read-only tool with `{}` input and a description mentioning loaded Customize and orphan comments.
- Fake app: add
```js
window.__addOrphanSection = function () {
  const entry = makeEntry({
    entryId: "c9.orphan",
    name: "",
    conditional: false,
    section: true,
    sectionTags: ["Orphan", "c9", "or"],
    active: true
  });
  gFilterBlade.filterData.filterEntries.push(entry);
};
window.__removeOrphanSection = function () {
  const entries = gFilterBlade.filterData.filterEntries;
  const index = entries.findIndex((entry) => entry.entryId === "c9.orphan");
  if (index >= 0) entries.splice(index, 1);
};
```
- `tests/unit/mcp-tools.test.ts`: add `fb_list_sections` to `expectedTools`; forwarding test.
- `tests/contract/mcp-stdio.test.ts`: count 34; assert the tool name.
- README/skill: add the tool and update the count to 34.

- [x] **Step 5: Run the tests and verify they pass**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rules.test.ts tests/contract/mcp-stdio.test.ts`
Expected: PASS.
Run: `npm.cmd run test:unit`, `npm.cmd run build`
Expected: PASS.

- [x] **Step 6: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/bridgeSource.ts src/filterblade/session.ts src/mcp/tools.ts tests/contract/custom-rules.test.ts tests/contract/fake-app/index.html tests/contract/mcp-stdio.test.ts tests/unit/mcp-tools.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md
git commit -m "feat: add section reads"
```

---

### Task 4: Live read acceptance, docs, and D1 review

**Files:**
- Create: `tests/live/custom-rules.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`, `docs/scibob-baza-gap-report.md`
- Modify: `docs/superpowers/plans/2026-12-01-stage-d1-custom-rule-reads.md` (check off completed steps)
- Review: fresh subagent on the whole D1 diff

**Interfaces:**
- Consumes all three read methods and `Status` fields.
- Produces live acceptance evidence and final D1 documentation.

- [x] **Step 1: Add the live read test**

Create `tests/live/custom-rules.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live custom rule and section reads", {skip: !live}, async () => {
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
    const status = await session.status();
    if (!status.saveLoaded) {
      const list = await bridge.call<any>("listCustomRules", [null]);
      assert.equal(list.error.code, "CUSTOMIZER_NOT_LOADED");
      return;
    }
    const rules = await session.listCustomRules();
    assert.match(rules.revision, /^sha256:/);
    assert.ok(rules.rules.length > 0);
    const first = rules.rules[0];
    const detail = await session.getCustomRule(first.entryId);
    assert.equal(detail.entryId, first.entryId);
    assert.match(detail.raw, /FilterBlade|Show|Hide/);
    const sections = await session.listSections();
    assert.ok(sections.sections.length > 0);
    assert.match(sections.revision, /^sha256:/);
  } finally {
    cdp.close();
  }
});
```

The unloaded branch is always testable. The loaded branch requires the user to open Customize / load the filter; run it manually after that and record the result.

- [x] **Step 2: Update final docs**

- README: "Implemented: D1 read-only custom rules and sections. Not implemented: D2-D5 custom-rule writes, custom-rule lifecycle, section edits, tier structure."
- Skill: read-only workflow, `CUSTOMIZER_NOT_LOADED`, 34 tools, condition indexing.
- Gap report: mark D1 implemented with live/unloaded evidence.
- Sync `.opencode/skills/poe2-lootfilter/SKILL.md` with `skill/SKILL.md`.
- Check off the plan steps.

- [x] **Step 3: Run the full verification set**

Run:
```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/custom-rules.test.ts
```
Expected: build clean; unit/contract pass; live read test passes the unloaded branch or the loaded branch when Customize is loaded.

- [x] **Step 4: Fresh reviewer on the D1 diff**

Dispatch a fresh general-purpose subagent to review the D1 diff read-only. Focus: loaded-state false positives, duplicate condition indexes, template/tier leakage, section/orphan correctness, tool count/docs, and no mutation/journal side effects. Apply any Critical/Important findings, rerun affected checks, then commit.

- [x] **Step 5: Commit**

```bash
git add tests/live/custom-rules.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/scibob-baza-gap-report.md docs/superpowers/plans/2026-12-01-stage-d1-custom-rule-reads.md
git commit -m "docs: record stage d1 custom rule reads"
```

---

## Self-Review Checklist

- [x] Spec D1 covered: loaded gate, status fields, custom-rule list/get, section list, tool count, docs, live test.
- [x] Every test step has a named test and exact assertions; every implementation step has a signature or algorithm.
- [x] Types match between `src/filterblade/types.ts`, bridge, session, and MCP tools.
- [x] `Status` literals in tests are updated.
- [x] Tool count is 34 after Task 3; stdio/unit assertions match.
- [x] No mutation, snapshot, journal, or `state/current` path is introduced.
- [x] Bridge version increments per task: v31, v32, v33; the final D1 bridge after the review fix is v35 and all live/self-check globals use the new constant. The v35 bump covers the `conditionKind` style-ident hardening.

## Post-review corrections (2026-12-01)

The fresh D1 review found that the first `listSections` implementation treated
`FilterWaypoint.entry` as an ID string. Live FilterBlade exposes a `FilterEntry` object there, and
orphan sections are `comment:` entries whose `isSectionEntry()` tags are set. The fix:

- resolves waypoint entries from either an object (`entry.entryId`) or a string ID, and uses the
  live entry object for section tags;
- detects orphans through `isSectionEntry()` tags, including `comment:` section entries, while
  excluding every waypoint-backed entry;
- returns `Continue` under `actions`, not `conditions`, and counts only structural conditions;
- unwraps bridge errors and validates all three reads with Zod at the session boundary;
- preserves `lineIndex`/`identIndex`/`kind` on `fb_get_entry` conditions and pins them in the
  entry contract;
- adds the loaded-status fields to the fake stdio session, models object, string, and
  `comment:`-backed waypoints plus a `comment:` orphan, and branches the live test on `saveLoaded`;
- asserts MCP `isError` for a new read and refreshes the plan snippets so the pre-fix string
  handling is not copied again;
- uses the `getFrozen()` fallback and bumps the bridge to `v35` so pages carrying v34 re-inject; style idents such as `CustomAlertSound`, `CommunitySound`, and `UsedEntryStyleCombi` are classified as style even if `getAppearanceIdents()` misses them.

Verification after the fix: build clean, unit 108/108, contract 102/102, live unloaded gate 1/1.
A read-only live shape probe against the real page found 64 `waypoint.entry` objects (zero string
entries), 49 tagged waypoint sections, and 17 `comment:` orphans with names taken from their
section tags; no section resolved to `[object Object]`. The loaded live branch still requires the
user to load the filter in Customize; the contract fixtures now cover the real waypoint object and
comment-orphan shape.
