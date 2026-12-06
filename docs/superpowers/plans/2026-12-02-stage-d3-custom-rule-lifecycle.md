# Stage D3 — Custom-Rule Lifecycle Implementation Plan

> **Status (2026-12-05): loaded live acceptance passed; D3 production-ready.** The D3 slice shipped at bridge `v48` (current after D4: `v50`). Loaded `the golden filter` add → read → clone → read → dry-run remove → remove → full page reload and cloud reload passed with no test rules left behind. Contract 144/144, unit 109/109. Condition/style overrides on `add`/`clone` remain deferred to the D2 tools after creation.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add safe create/clone/remove operations for loaded custom rules, with deterministic IDs, revision binding, dry-run/rollback, snapshots, journal, and orphan-change cleanup.

**Architecture:** `fb_edit_custom_rule` grows `add`, `clone`, and `remove` ops. Add uses an `EntryBuilder` selected by `templateBuilderName` or by a frozen template `templateEntryId`, calls `builder.addAdditionalEntry(null, newId)`, derives a deterministic `${builder.name}D<base36(idHash)>` ID, applies a `Target` change for the default/requested target, enables the entry, and calls `elementAdder.checkForNewTiers` so `currentEntries`/`childElements` stay aligned. Clone uses the source entry's builder and the app's `FilterEntry.clone()`; remove uses the builder's `elementAdder.removeTier(index)` and `TierChange.removeConditionalChangesByEntryID` with a full `TierChange` value. The session reuses the D2 `editCustomRule` journal/snapshot/postcondition path; lifecycle dry runs validate preconditions without mutating the filter.

**Tech Stack:** TypeScript, Node test runner, Zod, CDP, FilterBlade (`EntryBuilder`, `ElementAdder_Tier`, `TierChange`, `FilterEntry.clone`).

**Spec:** `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`

## Global Constraints

- Every mutation requires `expectedRevision`; supports `dryRun`; writes a pre-snapshot; verifies a postcondition; restores atomically; journals the operation; honors `idempotencyKey`; holds the mutation lock.
- Stage D writes require the filter loaded in Customize (`getCurrentlyLoadedSaveState()`); otherwise `CUSTOMIZER_NOT_LOADED`. Never auto-load.
- Target only materialized editable custom rules by stable `entryId`. Reject frozen templates, generated tier entries (`NewTier`), sections, fillers, comments, and unknown entries.
- Use app APIs: `EntryBuilder.addAdditionalEntry`, `EntryBuilder.integrate`, `EntryBuilder.removeEntry`, `ElementAdder_Tier.removeTier`, `TierChange.removeConditionalChangesByEntryID`, `FilterEntry.clone`. Do not hand-craft save JSON or edit raw filter text.
- Duplicate display names are allowed. Duplicate `entryId`s return `CUSTOM_RULE_EXISTS`.
- `add` requires `templateBuilderName` or `templateEntryId`; a blank rule is unsupported unless the app exposes a blank pattern.
- `clone` copies conditions/style/target/priority, requires a new name, and resets GUI order.
- `remove` removes every conditional change and tier-list membership for the entry; a missing builder/element adder returns `CUSTOM_RULE_NOT_EDITABLE`.
- Bridge version increments for every bridge-source commit: `v41` Task 1, `v42` Task 2, `v48` after the live fix pass (Task 3 deferred).
- Tool count stays 35. Update README, both SKILL copies, stdio tests, and docs in the same task as each visible change.

## Review Focus

- Deterministic IDs: dry run and a retry with the same `idempotencyKey`/payload return the same ID; a real duplicate returns `CUSTOM_RULE_EXISTS`.
- Add/clone leaves the new rule materialized, integrated, target/priority/style/conditions correct, and tier-list membership consistent.
- Clone copies all conditions (including duplicate idents), style, target, priority, and display name override without touching the source.
- Remove deletes the entry, all conditional changes, and tier-list membership; no orphan changes remain for the removed `entryId`.
- Dry-run and every failure path leave the revision/state unchanged: lifecycle dry runs validate preconditions without mutating, and failure paths restore the exact pre-call save revision; frozen/tier/section/unloaded targets are rejected before mutation.

---

### Task 1: Add from template

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- Extends `CustomRuleOp` with:

```ts
| {
    entryId?: never;
    op: "add";
    templateBuilderName?: string;
    templateEntryId?: string;
    newEntryId?: string;
    name?: string;
    targetWaypoint?: string;
    priority?: number;
  }
```

- Bridge `add` result adds `createdEntryId` to `CustomRuleEditResult`.
- Bridge `applyCustomRuleEdits` receives `options.requestHash` from the session; the deterministic ID is `${builder.name}D` + `base36(requestHash)`.
- Produces helper `customRuleNewId(requestHash, builderName)` and `resolveTemplateBuilder(f, op)`.

- [x] **Step 1: Write failing add tests**

Add to `tests/contract/custom-rule-edits.test.ts`:

```ts
await t.test("dry runs adding a rule from a template with a deterministic id", async () => {
  const before = await session.status();
  const input = {
    expectedRevision: before.revision,
    dryRun: true,
    ops: [{op: "add" as const, templateBuilderName: "?CCustomRule", name: "New A", targetWaypoint: "c4.gear", priority: 4200}],
  };
  const first = await session.editCustomRule(input);
  const second = await session.editCustomRule(input);
  assert.equal(first.dryRun, true);
  assert.match(first.createdEntryId, /^\?CCustomRuleD[a-z0-9]+$/);
  assert.equal(second.createdEntryId, first.createdEntryId);
  assert.equal((await session.status()).revision, before.revision);
  assert.equal((await session.listCustomRules()).rules.some((rule) => rule.entryId === first.createdEntryId), false);
});

await t.test("adds a rule from a template and applies metadata", async () => {
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{op: "add", templateBuilderName: "?CCustomRule", name: "New A", targetWaypoint: "c4.gear", priority: 4200}],
  });
  assert.match(result.createdEntryId, /^\?CCustomRuleD/);
  const rule = await session.getCustomRule(result.createdEntryId);
  assert.equal(rule.name, "New A");
  assert.equal(rule.targetWaypoint, "c4.gear");
  assert.equal(rule.priority, 4200);
  assert.equal(rule.frozen, false);
  assert.ok(rule.conditions.length > 0);
});

await t.test("rejects missing templates and duplicate ids", async () => {
  const current = await session.status();
  await assert.rejects(
    () => session.editCustomRule({expectedRevision: current.revision, ops: [{op: "add", name: "No template"}]}),
    /TEMPLATE_REQUIRED/,
  );
  await assert.rejects(
    () => session.editCustomRule({expectedRevision: current.revision, ops: [{op: "add", templateBuilderName: "?Missing"}]}),
    /TEMPLATE_NOT_FOUND/,
  );
  const created = await session.editCustomRule({
    expectedRevision: current.revision,
    ops: [{op: "add", templateBuilderName: "?CCustomRule", newEntryId: "?CCustomRuleDduplicate"}],
  });
  await assert.rejects(
    () => session.editCustomRule({
      expectedRevision: created.revision,
      ops: [{op: "add", templateBuilderName: "?CCustomRule", newEntryId: "?CCustomRuleDduplicate"}],
    }),
    /CUSTOM_RULE_EXISTS/,
  );
});
```

Also cover `templateEntryId` resolving a frozen template; missing `name` leaves the template display name; `lineIndex`/condition overrides are deferred to Task 3; unloaded gate; unknown waypoint/priority invalid; non-mutating dry-run; stale revision.

- [x] **Step 2: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/custom-rule-edits.test.ts`
Expected: FAIL with `OPS_INVALID`/unsupported `add`.

- [x] **Step 3: Implement add in the bridge**

1. Extend `CustomRuleOp` and `CustomRuleEditResult` (`createdEntryId?: string | null`).
2. Add `requestHash` to bridge options in the session call.
3. `customRuleNewId(requestHash, builderName)`:
   - stable 32-bit string hash of `requestHash`, `hash >>> 0`, `.toString(36)`;
   - return `${builder.name}D` + base36. The ID must contain the builder name for `VisualEntryDropDownSelector.setEntry`; reject explicit IDs that do not with `CUSTOM_RULE_ID_INVALID`.
4. `resolveTemplateBuilder(f, op)`:
   - `templateBuilderName`: look up `f.commandManager.entryBuilderDictionary[name]`; must be an `EntryBuilder`; otherwise `TEMPLATE_NOT_FOUND`.
   - `templateEntryId`: find a frozen custom template entry; use `entry.parentEntryBuilder`; otherwise `TEMPLATE_NOT_FOUND`.
   - neither → `TEMPLATE_REQUIRED`.
5. Add planning: one `add` op per call (`ADD_BATCH_UNSUPPORTED` if mixed with other ops). Validate `name`/target/priority with existing helpers.
6. Create:
   - `const id = op.newEntryId ? String(op.newEntryId) : customRuleNewId(options.requestHash, builder.name)`;
   - reject if `builder.entryCollection[id]` or `f.filterData.filterEntries` contains it → `CUSTOM_RULE_EXISTS`;
   - `builder.addAdditionalEntry(null, id)`;
   - set name/target/priority before integrate using `entry.setMeta`, `builder.updateCustomRuleTarget`, `entry.setPriorityIndex`;
   - `builder.integrate(id)`.
7. Postcondition: entry exists, not frozen, `isCustomRule`, name/target/priority match; builder/tier membership present.
8. Dry-run: restore `before`, return `createdEntryId` and revision unchanged.
9. Bump bridge to `v41`.

- [x] **Step 4: Extend the fake app**

Add a fake `EntryBuilder`-like builder for `?CCustomRule` with:
- `patternCollection.default` = a cloneable custom rule template (frozen entry clone).
- `entryCollection`, `integrationData`, `accessCluster.default`, `defaultTarget`.
- `addAdditionalEntry(pattern, id)` clones the pattern, sets `entryId`, pushes to `customEntries`/`filterEntries`, sets `parentEntryBuilder`, adds default integration data.
- `addDefaultIntegrationData`, `updateCustomRuleTarget`, `integrate` (moves the entry into `filterData.filterEntries` and target list).
- `removeEntry` for Task 4; can be a stub here.

- [x] **Step 5: Run tests/verification and commit**

Run build, custom-rule contract, editor contract, unit. Commit: `git commit -m "feat: add custom rule lifecycle create"`.

---

### Task 2: Clone an existing custom rule

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- Extends `CustomRuleOp` with:

```ts
| {
    entryId: string | number;
    op: "clone";
    newEntryId?: string;
    name: string;
    targetWaypoint?: string;
    priority?: number;
  }
```

- Uses `FilterEntry.clone()` and the source builder.
- Produces `clone` planning/creation and postcondition.

- [x] **Step 1: Write failing clone tests**

```ts
await t.test("clones conditions, style, target, and priority", async () => {
  const source = await session.getCustomRule("?CustomRuleA");
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: "?CustomRuleA", op: "clone", name: "Clone A"}],
  });
  assert.match(result.createdEntryId, /^\?CCustomRuleD/);
  const clone = await session.getCustomRule(result.createdEntryId);
  assert.equal(clone.name, "Clone A");
  assert.equal(clone.targetWaypoint, source.targetWaypoint);
  assert.equal(clone.priority, source.priority);
  assert.deepEqual(clone.conditions, source.conditions.map((condition) => ({...condition, lineIndex: undefined}))); // lineIndex may differ
  assert.deepEqual(clone.style, source.style);
  assert.equal((await session.getCustomRule("?CustomRuleA")).name, source.name);
});

await t.test("requires a new name and a deterministic id", async () => {
  const current = await session.status();
  await assert.rejects(
    () => session.editCustomRule({expectedRevision: current.revision, ops: [{entryId: "?CustomRuleA", op: "clone"}]}),
    /NAME_REQUIRED/,
  );
  const input = {expectedRevision: current.revision, dryRun: true, ops: [{entryId: "?CustomRuleA", op: "clone", name: "Clone A"}]};
  const first = await session.editCustomRule(input);
  const second = await session.editCustomRule(input);
  assert.equal(first.createdEntryId, second.createdEntryId);
});
```

Also cover duplicate IDs, frozen/section/tier sources, and non-mutating dry-run validation.

- [x] **Step 2: Implement clone**

- Resolve the source with `customRuleFor` and its `parentEntryBuilder`.
- New ID from `op.newEntryId` or deterministic hash.
- `const clone = source.clone(); clone.entryId = id; clone.frozen = false; clone.active = true; clone.priorityIndex = builder.priorityIndex--;`
- `clone.setMeta("CustomUserEntryDisplayName", name)`; set target/priority if supplied.
- Add to `builder.entryCollection[id]`, `builder.addDefaultIntegrationData(id)`, set target, `builder.accessCluster["default"].addEntry(clone)`, `builder.integrate(id)`.
- Postcondition compares source and clone conditions/style/target/priority, ignoring `lineIndex` and display name.
- Bump bridge to `v42`.

- [x] **Step 3: Extend the fake app**

Add `clone()` to fake entries (deep-copy line config, style values, meta, priority, parent builder), and fake builder `addEntry`/`integrate` helpers shared with Task 1.

- [x] **Step 4: Run tests/verification and commit**

Run build, custom-rule contract, editor contract, unit. Commit: `git commit -m "feat: clone custom rules"`.

---

### Task 3: Add/clone condition and style overrides

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- `add`/`clone` accept optional `conditions?: Array<{ident; operator?; value; identIndex?}>` and `style?: {textColor?, borderColor?, backgroundColor?, fontSize?, visibility?, sound?, effect?, minimap?, disableDropSound?, styleCombo?}`.
- Reuses D2 `conditionChangeValue`/`applyConditionChange` and `VisualEditor`.

- [x] **Step 1: Write failing override tests**

- Add from template with `conditions` replacing the template's conditions and `style` overriding text color/font size.
- Clone with a different target/priority and one condition override.
- Reject invalid condition indexes/values before creating the rule.
- Dry-run returns the overrides in the preview but leaves no entry.

- [x] **Step 2: Implement**

After creation/integration, apply conditions:
- Start from the created entry's current conditions; for each desired condition, use the D2 `setCondition` path with `identIndex` from the request or append; remove existing conditions for idents not present in the override list only if the op is `add` (explicit replace).
- Apply style through the existing `VisualEditor`/`ConditionalChange` path with no item.
- Postcondition checks the final conditions/style.
- Bump bridge to `v43`.

- [x] **Step 3: Update MCP schema/docs and commit**

Add the optional condition/style fields to the `add`/`clone` union members; update README/skill examples. Commit: `git commit -m "feat: add custom rule overrides"`.

---

### Task 4: Remove a custom rule

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/custom-rule-edits.test.ts`

**Interfaces:**
- Extends `CustomRuleOp` with `{entryId: string | number; op: "remove"}`.
- Uses `builder.elementAdder.getIndexOfEntry(entry)` and `await builder.elementAdder.removeTier(index)`, then `TierChange.removeConditionalChangesByEntryID(TierChange.createChangeValue(builder.name, "remove", entryId))`.
- If the element adder is missing or the index is `-1`, return `CUSTOM_RULE_NOT_EDITABLE`.

- [x] **Step 1: Write failing remove tests**

```ts
await t.test("removes a custom rule and all its conditional changes", async () => {
  const created = await session.editCustomRule({
    expectedRevision: (await session.status()).revision,
    ops: [{op: "add", templateBuilderName: "?CCustomRule", name: "Remove Me"}],
  });
  const before = await session.status();
  const result = await session.editCustomRule({
    expectedRevision: before.revision,
    ops: [{entryId: created.createdEntryId, op: "remove"}],
  });
  assert.equal(result.changes[0]?.property, "remove");
  await assert.rejects(() => session.getCustomRule(created.createdEntryId), /CUSTOM_RULE_NOT_FOUND/);
  const content = JSON.parse((await session.getState()).saveStateContent);
  const changes = (content.changeGroups || []).flatMap((group) => group.groupChanges || []);
  assert.equal(changes.some((change) => change.changeValue && String(change.changeValue.entryId) === created.createdEntryId), false);
});

await t.test("rejects removing frozen, tier, and section entries", async () => { ... /CUSTOM_RULE_NOT_EDITABLE/ });
```

Also cover non-mutating dry-run validation, missing element adder, and postcondition failure rollback.

- [x] **Step 2: Implement remove**

- Resolve the rule + builder.
- Find index via `builder.elementAdder.getIndexOfEntry(entry)`; `-1` → `CUSTOM_RULE_NOT_EDITABLE`.
- `await builder.elementAdder.removeTier(index)`.
- Call `TierChange.removeConditionalChangesByEntryID(TierChange.createChangeValue(builder.name, "remove", entryId))` to remove any residual conditional changes; a bare `{entryId}` is rejected by `migrateTierChangeValue`.
- `changes` entry `{entryId, property: "remove", from: summary, to: null}`.
- Postcondition: `getCustomRule(entryId)` returns `CUSTOM_RULE_NOT_FOUND`; no conditional changes for the entry; tier membership absent; the element adder no longer lists the entry and its child slot is cleared.
- Dry-run validates the entry/adder/child preconditions without mutating; actual failure paths restore.
- Bump bridge to `v48`.

- [x] **Step 3: Extend the fake app**

Fake `elementAdder.removeTier(index)` removes the entry from `filterEntries`/`customEntries`, deletes builder collections, removes tier membership, and calls a fake `TierChange.removeConditionalChangesByEntryID` that filters conditional changes from `saveStateContent`.
Add a `missingElementAdder` / `badRemovePostcondition` flag for negative tests.

- [x] **Step 4: Run tests/verification and commit**

Run build, custom-rule contract, editor contract, unit. Commit: `git commit -m "feat: remove custom rules"`.

---

### Task 5: Live acceptance, docs, and D3 review

**Files:**
- Create: `tests/live/custom-rule-lifecycle.test.ts`
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`, `docs/live-acceptance-report.md`, this plan
- Review: fresh subagent on the D3 diff

**Interfaces:**
- Consumes add/clone/remove; produces live evidence and docs.

- [x] **Step 1: Add the live test**

- Unloaded branch: `add` returns `CUSTOMIZER_NOT_LOADED`; no mutation.
- Loaded branch: add a temporary rule from a template with a deterministic ID; assert it appears; remove it in `finally`; assert it is gone and no conditional changes remain. If add is unsupported live, return `CUSTOM_RULE_LIFECYCLE_UNSUPPORTED` and record it; do not leave a test rule behind.
- Add a clone/remove dry run and an actual remove.

- [x] **Step 2: Update docs**

- README: add lifecycle ops, tool count stays 35, bridge `v48`/`v48`, errors `TEMPLATE_REQUIRED`, `TEMPLATE_NOT_FOUND`, `CUSTOM_RULE_EXISTS`, `CUSTOM_RULE_ID_INVALID`, `NAME_REQUIRED`, `CUSTOM_RULE_LIFECYCLE_UNSUPPORTED`.
- Both SKILL copies: add/clone/remove workflow, deterministic ID, cleanup guarantee.
- Gap report: mark D3 implemented; note live lifecycle support and any unsupported sub-path.

- [x] **Step 3: Full verification**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/custom-rule-lifecycle.test.ts
```

- [x] **Step 4: Fresh review**

Dispatch a fresh reviewer on the whole D3 diff. Focus: deterministic ID/idempotency, clone completeness, orphan conditional changes, builder/element-adder absence, dry-run/rollback, and docs/tool count. Apply Critical/Important findings, rerun affected checks, commit.

- [x] **Step 5: Commit**

```bash
git add tests/live/custom-rule-lifecycle.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/live-acceptance-report.md docs/superpowers/plans/2026-12-02-stage-d3-custom-rule-lifecycle.md
git commit -m "docs: record stage d3 custom rule lifecycle"
```

---

## Self-Review Checklist

- [x] Add uses only builder/pattern/integrate APIs and returns a deterministic `${builder.name}D...` ID.
- [x] Clone copies conditions, style, target, priority, and resets GUI order.
- [x] Remove clears the entry, all conditional changes, and tier-list membership.
- [x] Every failure path restores the exact pre-call revision; lifecycle dry-run leaves no entry and does not mutate.
- [x] Duplicate IDs, missing templates, frozen/tier/section targets, and missing element adders fail closed.
- [x] Contract tests cover add, clone, remove, duplicate ID, idempotency, orphan cleanup, dry-run, rollback.
- [x] Live test leaves no temporary rule behind.
- [x] Tool count stays 35; bridge version and docs are current.

## Loaded live acceptance (2026-12-05)

- Loaded `the golden filter` (5668 changes) in a visible Chrome profile and ran the lane:
  `add → read → clone → read → dry-run remove → remove clone → remove source → full page reload → cloud reload`.
- The created IDs contained the builder name (`?CUniversalCustomRuleDD...`); add wrote the default
  `Target`, enabled the entry, and kept `currentEntries`/`childElements` aligned. Clone copied
  conditions/style/target/priority. Remove cleared the tier entry, conditional changes, element-adder
  slot, and left the save content byte-identical to the pre-test content.
- Full page reload plus a fresh cloud load of `the golden filter` showed no test rules and 5668 changes.
- Verification after the fix pass: build clean, unit 109/109, contract 144/144, loaded live
  add/clone/remove/reload pass. Bridge is `v48`, global `__fbBridge_v48`, 35 tools.
- Deferred: condition/style overrides on `add`/`clone` use the D2 tools after creation.
