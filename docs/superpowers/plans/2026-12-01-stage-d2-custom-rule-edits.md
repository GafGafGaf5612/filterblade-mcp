# Stage D2 — Existing Custom-Rule Edits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add safe, revision-bound edits for existing custom rules: rename, target section, priority, condition add/update/remove, and appearance/visibility through `fb_edit_rules`.

**Architecture:** The bridge validates an op batch against the loaded filter model and writes through the app's `ConditionalChange` / `changeStorage.addAndApplyChange` path. Every op is applied to the materialized `FilterEntry`, then the bridge checks the effective rule state and that no other rule's changes appeared before committing or restoring. Appearance edits reuse `VisualEditor` and extend `fb_edit_rules` to custom conditional entries. The session wraps the bridge call in the existing operation journal, snapshots, idempotency, and mutation lock. The MCP server adds one tool, `fb_edit_custom_rule` (35 tools total).

**Tech Stack:** TypeScript, Node test runner, Zod, Chrome DevTools Protocol, FilterBlade browser APIs (`FilterEntry`, `ConditionalChange`, `VisualEditor`, `EntryBuilder`).

**Spec:** `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`

## Global Constraints

- Every mutation requires `expectedRevision`; support `dryRun`; write a pre-snapshot; verify a postcondition; restore atomically on failure; journal the operation; honor `idempotencyKey`; hold the in-process mutation lock.
- Stage D writes require the filter to be loaded in Customize (`changeStorage.getCurrentlyLoadedSaveState()`); otherwise return `CUSTOMIZER_NOT_LOADED`. Never auto-load.
- Target only materialized editable custom rules by stable `entryId`. Reject frozen templates, generated tier entries (`NewTier`), sections, fillers, comments, and unknown entries.
- Use `ConditionalChange.createChangeValue` and `changeStorage.addAndApplyChange("conditional", ...)`. Do not hand-craft save JSON or edit raw filter text.
- Persisted condition identity is `{identifier, mode, index, version, isReal}`; duplicate idents are addressed by their occurrence index, never collapsed.
- Tool count becomes 35 after Task 1. Bridge version increments for every bridge-source commit: `v36` Task 1, `v37` Task 2, `v38` Task 3, `v39` Task 4, `v40` post-review fixes. Update README, both SKILL copies, stdio tests, and docs in the same task as each change.
- Verification commands: `npm.cmd run build`, `npm.cmd run test:unit`, `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`, and the live command with the current CDP port for Task 5.
- Each task ends with a fresh review of that task's diff. D2 ends with a fresh review of the whole slice and a gap-report update.

## Review Focus

- Duplicate-ident conditions (`ItemLevel`, `HasExplicitMod`) keep separate occurrence indexes and operators after set/remove; no line shifts silently retarget another condition.
- Rename/target/priority edits change only the target rule and preserve its conditions, style, tier-list membership, and lock state.
- Frozen templates, tier entries, sections, fillers, comments, and unloaded state are rejected without touching the page.
- List-based condition edits (`BaseType`, `Class`, `Rarity`, `HasExplicitMod`) preserve the line operator, apply added/removed values correctly, and do not alter tier-list membership unless the app's own change path does so.
- Dry-run and every failure path restore the exact pre-call save revision and leave no extra conditional changes or tier changes.

---

### Task 1: Custom-rule edit scaffold and metadata ops

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/fake-app/index.html`
- Create: `tests/contract/custom-rule-edits.test.ts`
- Modify: `tests/unit/mcp-tools.test.ts`, `tests/contract/mcp-stdio.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`

**Interfaces:**
- Produces:

```ts
export type CustomRuleOp =
  | {entryId: string | number; op: "rename"; name: string}
  | {entryId: string | number; op: "setTarget"; waypointId: string}
  | {entryId: string | number; op: "setPriority"; priority: number}
  | {entryId: string | number; op: "setCondition"; ident: string; operator?: string | [string, number]; value: unknown; identIndex?: number; lineIndex?: number}
  | {entryId: string | number; op: "removeCondition"; ident: string; identIndex?: number; lineIndex?: number};

export type CustomRuleChange = {
  entryId: string;
  property: "name" | "target" | "priority" | "condition";
  ident?: string;
  identIndex?: number;
  from: unknown;
  to: unknown;
};

export type CustomRuleEditInput = {
  expectedRevision: string;
  dryRun?: boolean;
  idempotencyKey?: string;
  ops: CustomRuleOp[];
};

export type CustomRuleEditResult = {
  revision: string;
  changes: CustomRuleChange[];
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};
```

- Bridge: `applyCustomRuleEdits(ops, options)` where `options = {expectedRevision, dryRun, opId}`.
- Session: `editCustomRule(input: CustomRuleEditInput): Promise<CustomRuleEditResult>`.
- MCP tool: `fb_edit_custom_rule`; input `{expectedRevision, dryRun?, idempotencyKey?, ops: [...]}`; one or more ops.

- [x] **Step 1: Write failing metadata-op contract tests**

Create `tests/contract/custom-rule-edits.test.ts` using the same Chrome/fake-app setup as `tests/contract/custom-rules.test.ts`. Tests:

```ts
await t.test("dry runs rename, target, and priority without changing the revision", async () => {
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    dryRun: true,
    ops: [
      {entryId: "?CustomRuleA", op: "rename", name: "Renamed A"},
      {entryId: "?CustomRuleA", op: "setTarget", waypointId: "c0.start"},
      {entryId: "?CustomRuleA", op: "setPriority", priority: 5000},
    ],
  });
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.changes.map((change) => change.property), ["name", "target", "priority"]);
  assert.equal((await session.status()).revision, before.revision);
  const rule = await session.getCustomRule("?CustomRuleA");
  assert.equal(rule.name, "Shared Name");
  assert.equal(rule.targetWaypoint, "c4.gear");
  assert.equal(rule.priority, 6000);
});

await t.test("applies rename, target, and priority and preserves conditions", async () => {
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [
      {entryId: "?CustomRuleA", op: "rename", name: "Renamed A"},
      {entryId: "?CustomRuleA", op: "setTarget", waypointId: "c0.start"},
      {entryId: "?CustomRuleA", op: "setPriority", priority: 5000},
    ],
  });
  assert.equal(result.dryRun, false);
  assert.notEqual(result.revision, before.revision);
  const rule = await session.getCustomRule("?CustomRuleA");
  assert.equal(rule.name, "Renamed A");
  assert.equal(rule.targetWaypoint, "c0.start");
  assert.equal(rule.targetSection, "Start");
  assert.equal(rule.priority, 5000);
  assert.equal(rule.conditions.length, 3);
  const other = await session.getCustomRule("?CustomRuleB");
  assert.equal(other.name, "Shared Name");
  assert.equal(other.priority, 5900);
});
```

Also cover: stale revision → `STATE_CHANGED` and a `human@` snapshot; unknown waypoint → `WAYPOINT_NOT_FOUND`; `?NameCollision` / `?TierRuleANewTier` / `c4.gear` → `CUSTOM_RULE_NOT_EDITABLE`; unloaded → `CUSTOMIZER_NOT_LOADED`; empty `ops` → `OPS_REQUIRED`; unknown entry → `CUSTOM_RULE_NOT_FOUND`; forced postcondition failure → `POSTCONDITION_FAILED` and revision restored.

- [x] **Step 2: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rule-edits.test.ts`
Expected: FAIL because `editCustomRule`/`applyCustomRuleEdits` do not exist.

- [x] **Step 3: Add the types and bridge method**

Add the types above to `src/filterblade/types.ts`.

In `bridgeSource.ts`, add `applyCustomRuleEdits(ops, options)` next to `applyEdits`:

1. Load `f`, call `requireLoaded`, copy the auto-save, check `options.expectedRevision`.
2. Resolve each `entryId` with a helper `customRuleFor(f, entryId)`:
   - absent → `{error:{code:"CUSTOM_RULE_NOT_FOUND", details:{entryId}}}`
   - `!isCustomRule(entry)` → `{error:{code:"CUSTOM_RULE_NOT_EDITABLE", details:{entryId, kind: entryKind(entry), frozen: isFrozen(entry)}}}`
3. Validate metadata ops:
   - `rename`: trimmed non-empty, max 200 characters, no control characters; otherwise `NAME_INVALID`.
   - `setTarget`: `filterData.waypoints.getByID(waypointId)` must exist; otherwise `WAYPOINT_NOT_FOUND`.
   - `setPriority`: integer `0..1_000_000`; otherwise `PRIORITY_INVALID`.
   - condition ops: return `{error:{code:"CONDITION_EDIT_UNSUPPORTED"}}` until Task 2.
4. Reject two metadata ops with the same `entryId|op` as `DUPLICATE_TARGET`.
5. Snapshot the target rules before applying with a helper `customRuleEditState(entry, order, deltas, sections, targets)` returning `{entryId, name, targetWaypoint, priority, conditions: entryConditions(entry)}`.
6. Apply each op with:

```js
const identifier = {identifier: ident, mode: "normal", index: 1, version: 3, isReal: false};
const changeValue = ConditionalChange.createChangeValue(String(entry.entryId), identifier, newValue);
await f.changeStorage.addAndApplyChange("conditional", changeValue, entry);
```

`rename` → `{newName: name}`; `setTarget` → `{waypointId}`; `setPriority` → `{newPrioIndex: priority}`.
7. Re-read target states; build `changes` as `{entryId, property, from, to}`.
8. Verify each op's postcondition, then verify the conditional/normal change map gained keys only for the target entries. On any mismatch restore `before` and return `POSTCONDITION_FAILED`.
9. On thrown errors restore `before` and return `EDIT_FAILED`/`ROLLBACK_FAILED`.
10. On `dryRun`, restore `before`, return changes and the restored revision.
11. Bump `BRIDGE_VERSION` to `36` and the global to `__fbBridge_v36`.

- [x] **Step 4: Add session lifecycle**

Add `editCustomRule(input)` modeled exactly on `editRulesLocked` (`src/filterblade/session.ts:811-930`):
- `acquireMutation("fb_edit_custom_rule")`, `EXPECTED_REVISION_REQUIRED`, `OPS_REQUIRED`.
- `requireWritable(false, true)`, `assertPageIdle()`.
- `operations.begin({tool:"fb_edit_custom_rule", requestHash: revisionOf(input), idempotencyKey, expectedRevision, preRevision})`.
- pre-snapshot label `pre-edit`, `operations.attachSnapshot`, `markApplying`.
- bridge call `applyCustomRuleEdits(input.ops, {expectedRevision, dryRun, opId})` with a 120s timeout.
- same `STATE_CHANGED` human snapshot, `markUnknown`/`fail`, post-snapshot, checkpoint, and result mapping as `editRulesLocked`.

- [x] **Step 5: Register the MCP tool and update counts**

Register `fb_edit_custom_rule` after `fb_edit_rules`:
- title `Edit custom rule`
- description says it edits loaded custom rules only, requires `expectedRevision`, supports `dryRun`, and rejects frozen/tier/section/unloaded targets. Condition ops are accepted by the schema but return `CONDITION_EDIT_UNSUPPORTED` in this task.
- input schema mirrors `CustomRuleOp`; `entryId` uses `entryIdInputSchema`; `operator` is `z.union([z.string().min(1), z.tuple([z.string().min(1), z.number().int().nonnegative()])])`; `identIndex`/`lineIndex` are nonnegative ints; `value` is `z.unknown()`.
- handler calls `session.editCustomRule(...)`.
- update `expectedTools` (35), stdio count/name assertions, README tool table/text, both SKILL tool lists, and D2 scope notes.

- [x] **Step 6: Extend the fake app for metadata changes**

Add to `tests/contract/fake-app/index.html`:
- `window.ConditionalChange = {createChangeValue: (entryId, identifier, newValue) => ({version: 3, entryId, identifier, newValue})}`.
- `changeStorage.addAndApplyChange(changeType, changeValue, entry)`:
  - `Target`: `entry.parentEntryBuilder.updateCustomRuleTarget(entryId, waypointId); entry.parentEntryBuilder.integrate(entryId)`.
  - `ConditionalEntryPriorityIndex`: `entry.setPriorityIndex(entry.parentEntryBuilder, newValue.newPrioIndex)`.
  - `CustomUserEntryDisplayName`: `entry.setMeta("CustomUserEntryDisplayName", newValue.newName)`.
  - append the conditional change to `saveState.saveStateContent` (`changeType:"conditional"`, no `items`).
- Fake `?CustomRuleA.parentEntryBuilder` gains `integrate`, `updateCustomRuleTarget`, and a `targets` map; fake entries gain `setPriorityIndex`, `setMeta`.
- `applyContent()` applies conditional `Target`, `ConditionalEntryPriorityIndex`, and `CustomUserEntryDisplayName` changes when the save is reloaded/restored.
- Add `window.__testState.failCustomPostcondition` and a branch that changes a second rule after a successful op.

- [x] **Step 7: Run the tests and verification**

Run:
```powershell
npm.cmd run build
$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rule-edits.test.ts tests/contract/mcp-stdio.test.ts
npm.cmd run test:unit
```
Expected: new contract tests pass, stdio reports 35 tools, unit passes.

- [x] **Step 8: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/bridgeSource.ts src/filterblade/session.ts src/mcp/tools.ts tests/contract/fake-app/index.html tests/contract/custom-rule-edits.test.ts tests/unit/mcp-tools.test.ts tests/contract/mcp-stdio.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md
git commit -m "feat: add custom rule metadata edits"
```

---

### Task 2: Operator and direct-value conditions

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- Consumes `applyCustomRuleEdits`, `CustomRuleOp`.
- Produces condition helpers inside the bridge: `conditionStrategy(ident)`, `conditionTarget(entry, op)`, `conditionChangeValue(entry, op)`, `conditionAfter(entry, op)`.
- Supported strategies this task: `numeric`, `bool`, `direct`. List and valueless/action/style/metadata remain unsupported.

- [x] **Step 1: Write failing tests**

Add:
```ts
await t.test("updates the second duplicate ItemLevel line by identIndex", async () => {
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "ItemLevel", identIndex: 2, operator: "<=", value: 90}],
  });
  const rule = await session.getCustomRule("?CustomRuleB");
  const lines = rule.conditions.filter((condition) => condition.ident === "ItemLevel");
  assert.deepEqual(lines.map((line) => line.identIndex), [1, 2]);
  assert.deepEqual(lines.map((line) => line.operator), [">=", "<="]);
  assert.deepEqual(lines.map((line) => line.value), [80, 90]);
  assert.equal(result.changes[0]?.identIndex, 2);
});

await t.test("adds and removes an AreaLevel condition", async () => {
  const before = await session.status();
  await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "AreaLevel", operator: ">=", value: 75}],
  });
  let rule = await session.getCustomRule("?CustomRuleB");
  assert.equal(rule.conditions.filter((condition) => condition.ident === "AreaLevel").length, 1);
  const current = await session.status();
  await session.editCustomRule({
    expectedRevision: current.revision,
    ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "AreaLevel", identIndex: 1}],
  });
  rule = await session.getCustomRule("?CustomRuleB");
  assert.equal(rule.conditions.some((condition) => condition.ident === "AreaLevel"), false);
});

await t.test("sets and removes a boolean condition", async () => {
  const before = await session.status();
  await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "Corrupted", value: true}],
  });
  let rule = await session.getCustomRule("?CustomRuleB");
  assert.equal(rule.conditions.find((condition) => condition.ident === "Corrupted")?.value, "True");
  const current = await session.status();
  await session.editCustomRule({
    expectedRevision: current.revision,
    ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "Corrupted", identIndex: 1}],
  });
  rule = await session.getCustomRule("?CustomRuleB");
  assert.equal(rule.conditions.some((condition) => condition.ident === "Corrupted"), false);
});
```

Add negative tests: duplicate ident without `identIndex` → `CONDITION_INDEX_REQUIRED`; `lineIndex` mismatch → `CONDITION_INDEX_INVALID`; `Continue` → `CONDITION_NOT_EDITABLE`; `SetTextColor` → `CONDITION_NOT_EDITABLE`; non-numeric `ItemLevel` → `CONDITION_VALUE_INVALID`; bad operator → `CONDITION_OPERATOR_INVALID`; dry-run restores exactly; forced postcondition failure restores.

Add `ItemLevel` lines (80/100) to fake `?CustomRuleB` so the duplicate index is real.

- [x] **Step 2: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rule-edits.test.ts`
Expected: FAIL with `CONDITION_EDIT_UNSUPPORTED`.

- [x] **Step 3: Implement condition helpers in the bridge**

Add:
- `conditionStrategy(ident)`: call `getFilterIdentStrategy(ident)` in a try/catch; return `{ok:false, code:"CONDITION_IDENT_UNKNOWN"}` on throw.
- `conditionKindOk(ident)`: use `conditionKind(ident) === "condition"`; otherwise `CONDITION_NOT_EDITABLE`.
- `conditionOccurrences(entry, ident)`: filter `entryConditions(entry)` by ident; return indexes/line indexes.
- `conditionTarget(entry, op)`: validate `identIndex` (1-based), `lineIndex` if supplied, and existence. For `setCondition` allow `identIndex === occurrences.length + 1` to append; otherwise require an existing occurrence. For `removeCondition` require an existing occurrence. Reject two condition ops with the same `entryId|ident|identIndex` as `DUPLICATE_TARGET`.
- `conditionChangeValue(entry, op)`:
  - numeric: `{isWildcard:false, numericValue:Number(op.value), operator:op.operator, version:2}`; identifier mode `normal`.
  - bool: newValue `op.value === true ? "True" : "False"`; identifier mode `normal`.
  - direct string/number: `String(op.value)`; identifier mode `normal`.
  - remove numeric: `{isWildcard:true, numericValue:null, operator:null, version:2}`.
  - remove bool/direct: `false`.
- Apply via `ConditionalChange.createChangeValue(entryId, identifier, newValue)` and `addAndApplyChange`.
- Postcondition compares `entryConditions(after)` at the same `ident`/`identIndex`; for remove, asserts the occurrence count decreased and no condition moved into the removed index with a different ident.
- Bump bridge to `37`.

- [x] **Step 4: Extend the fake app**

Add to `makeEntry` a closed-over `applyCondition` helper that mutates `config.conditions`, `conditionValues`, `conditionOperators` for:
- numeric/direct set/remove by occurrence index,
- bool set/remove,
- appending a new ident at the end.
`changeStorage.addAndApplyChange` calls it for condition identifiers. `applyContent()` replays conditional condition changes using the same helper so restore/dry-run works. Keep `getIdentList`, `getDynamicValue`, and `get_Opera` as the source of truth.

- [x] **Step 5: Run tests/verification and commit**

Run build, the custom-rule contract test, and unit tests. Expected: all pass; dry-run revision unchanged.
Commit: `git commit -m "feat: edit custom rule scalar conditions"`.

---

### Task 3: List-based conditions

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- Extends `conditionChangeValue` for `getFilterIdentStrategy(ident) === "set"` (`BaseType`, `Class`, `Rarity`, `HasExplicitMod`).
- Uses `identifier.mode = "change"` and `newValue = {version:2, logic:"change", isWildcard, added, removed, operator}`.

- [x] **Step 1: Write failing tests**

Add:
```ts
await t.test("updates a list condition with added and removed values", async () => {
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "BaseType", value: ["Vile Robe", "Sleek Jacket"]}],
  });
  const rule = await session.getCustomRule("?CustomRuleB");
  const base = rule.conditions.find((condition) => condition.ident === "BaseType");
  assert.deepEqual(base?.value, ["Vile Robe", "Sleek Jacket"]);
  assert.deepEqual(result.changes[0]?.from, ["Vile Robe"]);
  assert.deepEqual(result.changes[0]?.to, ["Vile Robe", "Sleek Jacket"]);
});

await t.test("edits the second duplicate HasExplicitMod line without touching the first", async () => {
  const before = await session.status();
  await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "setCondition", ident: "HasExplicitMod", identIndex: 2, operator: [">=", 2], value: ["of Fury", "of Rage"]}],
  });
  const rule = await session.getCustomRule("?CustomRuleB");
  const mods = rule.conditions.filter((condition) => condition.ident === "HasExplicitMod");
  assert.deepEqual(mods.map((mod) => mod.identIndex), [1, 2]);
  assert.deepEqual(mods.map((mod) => mod.value), [["of War"], ["of Fury", "of Rage"]]);
  assert.deepEqual(mods.map((mod) => mod.operator), [[">=", 2], [">=", 2]]);
});

await t.test("removes a list condition with a wildcard change", async () => {
  const before = await session.status();
  const beforeRule = await session.getCustomRule("?CustomRuleB");
  await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleB", op: "removeCondition", ident: "Class", identIndex: 1}],
  });
  const rule = await session.getCustomRule("?CustomRuleB");
  assert.equal(rule.conditions.some((condition) => condition.ident === "Class"), false);
  assert.equal(rule.conditionCount, beforeRule.conditionCount - 1);
});
```

Add `BaseType: ["Vile Robe"]` and `HasExplicitMod` duplicate operators/values to fake `?CustomRuleB`. Negative tests: empty array → `CONDITION_VALUE_INVALID`; duplicate values → `CONDITION_VALUE_INVALID`; bad operator tuple → `CONDITION_OPERATOR_INVALID`; dry-run restore.

- [x] **Step 2: Implement list changes**

In `conditionChangeValue`:
- Resolve current values with `entry.getDynamicValue(ident, false, index) ?? []`.
- Normalize desired strings (trim, reject empty/control chars, reject duplicates).
- `added = desired.filter((value) => !current.includes(value))`; `removed = current.filter((value) => !desired.includes(value))`.
- Operator: `op.operator ?? entry.get_Opera(ident, false, index) ?? "=="`; accept a string or `[string, number]` and validate.
- If `added` and `removed` are both empty, return `NO_CHANGES`.
- For remove, newValue `{isWildcard:true, version:2}`; identifier mode `change`.
- Postcondition compares the whole array and operator at `identIndex`.
- Bump bridge to `38`.

- [x] **Step 3: Extend the fake app list replay**

Fake `applyCondition` handles list newValue: if `isWildcard`, remove the line; else filter `removed` and append `added` in order, set the operator, and normalize `conditionValues` for that occurrence. `applyContent()` replays it.

- [x] **Step 4: Run tests/verification and commit**

Run build, custom-rule contract, entries contract (to ensure `BaseType` read output still matches), and unit. Commit: `git commit -m "feat: edit custom rule list conditions"`.

---

### Task 4: Appearance and visibility on custom rules

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/editor.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`

**Interfaces:**
- Extends `resolveEditTarget(f, edit)` to return `{key: entryId, item: null, entry, names:[entryId, displayName]}` for an editable custom conditional entry.
- `VisualEditor` is constructed with `item ? [item] : []`.
- `changeMap` uses `changeValue.entryId` as `ruleId` when present.

- [x] **Step 1: Write failing tests**

Add to `tests/contract/editor.test.ts`:
```ts
await t.test("edits appearance on a custom conditional rule", async () => {
  const before = await session.status();
  const result = await session.editRules({
    expectedRevision: before.revision,
    edits: [{entryId: "?CustomRuleA", style: {textColor: "rgb(1, 2, 3)", disableDropSound: true}, visibility: "Hide"}],
  });
  assert.equal(result.dryRun, false);
  assert.deepEqual(result.changes.map((change) => change.property).sort(), ["disableDropSound", "textColor", "visibility"]);
  const rule = await session.getCustomRule("?CustomRuleA");
  assert.equal(rule.style.textColor, "rgb(1, 2, 3)");
  assert.equal(rule.disableDropSound, true);
  assert.equal(rule.showHide, "Hide");
});

await t.test("rejects appearance edits on frozen, tier, and section entries", async () => {
  const current = await session.status();
  for (const entryId of ["?NameCollision", "?TierRuleANewTier", "c4.gear"]) {
    await assert.rejects(
      () => session.editRules({expectedRevision: current.revision, edits: [{entryId, visibility: "Hide"}]}),
      /RULE_NOT_EDITABLE/,
    );
  }
});
```

Also assert dry-run restores revision, and a second rule's style is unchanged.

- [x] **Step 2: Implement target resolution and diff keys**

In `resolveEditTarget`:
- Before the OptionBasedItems lookup, if `edit.entryId` is present, find it in `f.filterData.filterEntries`.
- If found and `isCustomRule`, require `edit.id == null` or `String(edit.id) === entryId`; return `{key: entryId, item: null, entry, names:[entryId, displayNameOf(entry)].filter(Boolean)}`.
- If found but not editable, return `RULE_NOT_EDITABLE` with kind/frozen.

In `applyEdits`:
- `new VisualEditor(entry, item ? [item] : [], "")`.
- `changeMap`: `const ruleId = value.entryId != null ? String(value.entryId) : (item && ... ? ... : "global")`.
- Keep `diffChanges`/`allowed` behavior; custom changes now have `ruleId = entryId`, so the standard unexpected-change check works.
- Bump bridge to `39`.

- [x] **Step 3: Extend the fake app appearance persistence**

Fake `upsertChange` writes `changeType:"conditional"` with `entryId` and no `items` when `entry.conditional` is true; otherwise keep the existing normal change. Fake `applyContent()` applies conditional appearance idents through `entry.setDynamicValue`. This makes dry-run/restore and postcondition checks exercise the real path.

- [x] **Step 4: Run tests/verification and commit**

Run build, editor contract, custom-rule contract, and unit. Commit: `git commit -m "feat: edit custom rule appearance"`.

---

### Task 5: Live acceptance, docs, and D2 review

**Files:**
- Create: `tests/live/custom-rule-edits.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`, `docs/scibob-baza-gap-report.md`, `docs/superpowers/plans/2026-12-01-stage-d2-custom-rule-edits.md`
- Review: fresh subagent on the whole D2 diff

**Interfaces:**
- Consumes all D2 methods; produces live evidence and final docs.

- [x] **Step 1: Add the live test**

`tests/live/custom-rule-edits.test.ts`:
- Skip unless `FILTERBLADE_LIVE=1`.
- Inject the bridge, read `session.status()`.
- If `!saveLoaded`: call `bridge.call("applyCustomRuleEdits", [[], {expectedRevision: status.revision, dryRun: true}])` and assert `CUSTOMIZER_NOT_LOADED`; return.
- If loaded: take the first `session.listCustomRules()` rule; run a dry-run `setPriority` to `priority + 1` and assert the revision is unchanged and the rule's priority is unchanged.
- Apply the same priority change, assert the rule's priority changed and `changes[0].property === "priority"`, then call `session.revert(<newest pre-edit snapshot>.id, result.revision)` and assert the priority returns to the original value.
- Do not rename or remove conditions in the live test; priority is reversible and does not touch the filter text semantics.

- [x] **Step 2: Update docs**

- README: add `fb_edit_custom_rule`, tool count 35, D2 implemented, D3-D5 still pending, bridge `v40`, examples/errors (`CONDITION_INDEX_REQUIRED`, `CONDITION_NOT_FOUND`, `CONDITION_VALUE_INVALID`, `WAYPOINT_NOT_FOUND`, `PRIORITY_INVALID`, `NAME_INVALID`).
- Both SKILL files: same tool count, D2 edit workflow, dry-run-first rule, condition index semantics, appearance via `fb_edit_rules` for custom conditional entries.
- Gap report: replace the D2 "proposed" text with implemented details and note the loaded live branch requirement.
- Mark the D2 plan steps complete; record live results.

- [x] **Step 3: Run the full verification set**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/custom-rule-edits.test.ts
```

Expected: build clean; unit/contract pass; live unloaded branch passes now and the loaded branch passes after the user loads the filter in Customize.

- [x] **Step 4: Fresh review**

Dispatch a fresh general-purpose reviewer on the D2 diff (`git diff <D2 base>..HEAD`). Focus: silent duplicate-index retargeting, stale/partial rollback, condition value shapes, frozen/tier/section gating, custom appearance diff keys, and tool/docs consistency. Apply Critical/Important findings, rerun affected checks, and commit.

- [x] **Step 5: Commit**

```bash
git add tests/live/custom-rule-edits.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/scibob-baza-gap-report.md docs/superpowers/plans/2026-12-01-stage-d2-custom-rule-edits.md
git commit -m "docs: record stage d2 custom rule edits"
```

---

## Self-Review Checklist

- [x] Every mutation requires `expectedRevision`, supports `dryRun`, snapshots pre-edit, journals, and restores on failure.
- [x] All custom-rule targets are stable `entryId`s; frozen/tier/section/filler/comment targets are rejected.
- [x] Duplicate ident indexes are validated against both `identIndex` and optional `lineIndex`.
- [x] Numeric, bool/direct, and list condition change values match the live save shapes.
- [x] Appearance edits use the existing `VisualEditor` path and produce conditional changes for custom entries.
- [x] No other entry's conditional keys or normal changes appear after an edit.
- [x] Tool count is 35 after Task 1; bridge versions v36-v39 are documented.
- [x] Contract tests cover dry-run, apply, restore, stale revision, unknown targets, duplicate indexes, postcondition failure, and rollback.
- [x] Live test covers the unloaded gate and a reversible loaded priority edit.

## Post-review corrections (2026-12-01)

The fresh D2 review found two Critical and eight Important issues. Fixes:

- Same-entry batches now apply metadata first, condition sets next, and removals per ident in descending `identIndex`; the expected state is cumulative per entry. Remove+set on the same line returns `CONDITION_BATCH_CONFLICT`.
- The whole postcondition phase is wrapped in rollback handling; a fault during evaluation restores the pre-state. New tests cover batch removals, remove+set, condition+rename, thrown postcondition, target style drift, inactive rules, numeric append defaults, and recording change shapes.
- `customRuleEditState` now includes style, visibility, style combo, tier-list group, frozen, and active state, so metadata/condition edits cannot silently change appearance or membership.
- Numeric values require a real finite number; direct strings reject control characters; unknown idents return `CONDITION_IDENT_UNKNOWN`; `Show`/`Hide` are rejected; `identIndex` is positive.
- The fake app records every `changeValue`, rejects wrong identifier modes, throws on unknown idents, and can inject postcondition/style failures. `selfCheck` checks `ConditionalChange`, `addAndApplyChange`, and `getFilterIdentStrategy`.
- The live test captures the pre-edit snapshot before mutable assertions and reverts in `finally`, with a reverse-priority fallback.
- Both SKILL copies and the tool descriptions now describe D2 appearance/condition support.

Verification after fixes: build clean, unit 109/109, contract 134/134, live unloaded gate 1/1. Loaded live branch remains pending the user loading the filter in Customize.
