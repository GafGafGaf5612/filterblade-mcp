# Stage C2 Tiering Writes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add safe, revision-bound writes for BTM layers and tier-list placements, with dry run, snapshots, postcondition checks, and automatic rollback.

**Architecture:** The bridge applies one targeted change set to the live auto-save, validates that only the requested tier assignments and locks changed, and restores the pre-edit save state on any failure. The session journals every attempt, saves a pre-snapshot, saves a post-snapshot on success, and writes `state/current.filterBladeSaveFile` only after validation. C2a delivers BTM writes first; C2b adds tier-list moves, adds, removes, and locks.

**Tech Stack:** TypeScript, Node test runner, MCP SDK, Zod, Chrome DevTools Protocol, FilterBlade page globals (`BaseTypeMatrixData`, `CustomSet`, `TierList`).

**Spec:** `docs/scibob-baza-gap-report.md` section 5, and the Stage C1 plan.

## Global Constraints

- Every mutation requires `expectedRevision` from `fb_status`, `fb_list_tier_lists`, `fb_get_tier_list`, `fb_list_btm`, or `fb_get_btm`.
- Reuse the existing operation journal, idempotency keys, recovery gate, and snapshot store.
- `dryRun` must leave the live page and `state/current.filterBladeSaveFile` byte-for-byte equal at the content fixpoint.
- A failed postcondition or exception must restore the pre-edit save state and return a named error; if restore fails, return `ROLLBACK_FAILED`.
- Reject unknown base types, out-of-range BTM tiers, invalid modes, duplicate items, and stale revisions before accepting an operation.
- Do not add create-tier, delete-tier, or rule-condition writes in C2.
- Bump the bridge version for every bridge-source change. C2 currently uses 30.

## Review Focus

- Locked items: moves and BTM sets must not silently drop or alter lock state unless a `lock` op or `mode: 2` explicitly requests it.
- Unknown or renamed base types: writes must fail with `BASE_TYPE_NOT_FOUND`, not create orphan layer entries.
- Ambiguous target tiers: if a tier has multiple sortable entries, require `targetEntryId`.
- Dry-run restore failure: the operation must be `ROLLBACK_FAILED` and leave an open/unknown journal record, never a false success.
- Empty/no-op batches: return `NO_CHANGES` without writing a snapshot or changing the revision.

---

## C2a: BTM writes

### Task 1: BTM write bridge and types

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/types.ts`
- Create: `src/filterblade/tiering.ts`
- Test: `tests/contract/tier-write.test.ts`

**Interfaces:**
- Produces: `BtmEditOp`, `BtmEditInput`, `BtmEditChange`, `BtmEditResult`.
- Produces: `TieringEditor.editBtm(input, opId): Promise<{revision, changes, beforeRevision, dryRun, saveState}>`.
- Produces bridge method `applyBtmEdits(btmName, ops, options)`.
- Option fields: `btmName`, `ops`, `expectedRevision`, `dryRun`, `opId`.

- [ ] **Step 1: Write failing contract tests**

In `tests/contract/tier-write.test.ts`, extend the fake app seed with a real BTM shape and assert:
`set` moves a base type from tier 4 to tier 2 and writes the dynamic layer;
`clear` removes the local entry;
`dryRun` restores the before revision;
stale revision returns `STATE_CHANGED`;
unknown base returns `BASE_TYPE_NOT_FOUND`;
tier 5 on a four-tier catchall BTM returns `TIER_OUT_OF_RANGE`;
mode 1 returns `BTM_MODE_INVALID`;
duplicate base types return `DUPLICATE_TARGET`;
postcondition failure rolls back and reports `POSTCONDITION_FAILED`.

- [ ] **Step 2: Run tests and verify they fail**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/tier-write.test.ts`
Expected: FAIL with missing `applyBtmEdits`/tool.

- [ ] **Step 3: Extend the BTM definition parser**

In `bridgeSource.ts`, parse the call's tier arrays and rule-set name. Keep the existing six-argument form and accept the five-argument form where tiers are argument 4. Add `parseNestedStringArrays(value)` returning `string[][] | null`, and store `{btmName, version, ruleSetName, catchall, tiers, tierCount}`. Keep `listBtm`/`getBtm` output unchanged.

- [ ] **Step 4: Add the bridge BTM write path**

Add helpers: `btmTierClusters(definition)` walks `filterData.filterStructure` collecting objects whose `name` matches a definition tier and whose `entryList` is an array; `btmTierData` builds `{tier, entries, items: []}`; `buildBtmData` instantiates `BaseTypeMatrixData`, seeds `data.data.localLayer` from the current merged layer, and returns it.

Add `applyBtmEdits(btmName, ops, options)`:
- Clone the auto-save, check `expectedRevision`, parse the definition, build the data.
- Pre-validate every op against `data.initial_b2t`, tier range, mode `0|2`, and duplicate base types.
- Apply `data.setBatch({[baseType]: tier}, mode ?? 0)`; `clear` uses the initial tier with mode 0.
- Call `data.updateChanges()`.
- Compare before/after BTM layer maps and tier-entry `BaseType` placements; only requested base types may change.
- Compare before/after auto-save change keys; only the target dynamic BTM change may differ.
- On any exception or postcondition failure, call `restoreState(before)` and return `EDIT_FAILED`/`POSTCONDITION_FAILED`/`ROLLBACK_FAILED`.
- On `dryRun`, restore before and return the before revision; otherwise return the new save state and revision.

- [ ] **Step 5: Add result schemas**

In `tiering.ts`, validate the bridge payload with Zod and expose `editBtm`. Reject missing `saveState` with `STATE_INVALID`.

- [ ] **Step 6: Run contract tests**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/tier-write.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/filterblade/bridgeSource.ts src/filterblade/types.ts src/filterblade/tiering.ts tests/contract/tier-write.test.ts
git commit -m "feat: add safe btm write path"
```

### Task 2: Session operation, journal, and MCP tool

**Files:**
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/unit/mcp-tools.test.ts`
- Modify: `tests/contract/mcp-stdio.test.ts`

**Interfaces:**
- Produces: `FilterBladeSession.editBtm(input: BtmEditInput): Promise<BtmEditResult>`.
- Produces: MCP tool `fb_edit_btm`.
- Produces: tool count 30 after C2a.

- [ ] **Step 1: Write failing unit/stdio tests**

Assert `fb_edit_btm` is registered, forwards `btmName`, `ops`, `expectedRevision`, `dryRun`, and an operationId, and that the stdio server lists 30 tools.

- [ ] **Step 2: Implement the shared tiering journal path**

In `session.ts`, add a private `editTiering` method that:
- requires `expectedRevision` and non-empty ops;
- calls `requireWritable`, `assertPageIdle`, `operations.begin`, and the existing snapshot helpers;
- calls the bridge, classifies `STATE_CHANGED` and validation codes as `failed`, transport errors as `unknown`, and postcondition/rollback errors as `failed` only when `rolledBack` is true;
- saves `pre-<tool>` and `post-<tool>` snapshots, verifies `revisionOf(saveState)`, writes `state/current.filterBladeSaveFile` only for non-dry runs, and completes the journal record.

- [ ] **Step 3: Add `editBtm`**

Delegate to `editTiering` with tool `fb_edit_btm`, request hash `{btmName, ops, dryRun}`, and `tiering.editBtm`.

- [ ] **Step 4: Add the MCP tool**

Register `fb_edit_btm` with `expectedRevision`, `btmName`, `ops` (`set|clear`), `dryRun`, and `idempotencyKey`. Mark it as a mutation, not read-only.

- [ ] **Step 5: Run unit, contract, and build**

Run: `npm.cmd run build; npm.cmd run test:unit`
Run: `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`
Expected: all pass; 30 tools.

- [ ] **Step 6: Commit**

```bash
git add src/filterblade/session.ts src/mcp/tools.ts tests/unit/mcp-tools.test.ts tests/contract/mcp-stdio.test.ts
git commit -m "feat: add fb_edit_btm"
```

### Task 3: Live BTM acceptance and docs

**Files:**
- Create: `tests/live/tiering.test.ts`
- Modify: `README.md`
- Modify: `skill/SKILL.md`
- Modify: `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/scibob-baza-gap-report.md`

**Interfaces:**
- Live test reads `MasterBtmGear`, picks one base type, runs dry run, applies a reversible tier change, clears it, and restores the pre-edit snapshot.

- [ ] **Step 1: Write the live acceptance test**

Use the appearance test's snapshot/revert pattern. Assert:
- `fb_get_btm("MasterBtmGear")` has 301 changes before the test.
- Dry run reports a change and leaves the revision unchanged.
- Apply changes the layer and revision.
- Clear returns the layer to the original value.
- A stale revision is rejected.
- Final content fixpoint equals the pre-test content and no operation is open.

- [ ] **Step 2: Run it**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="54649"; node --import tsx --test tests/live/tiering.test.ts`
Expected: PASS with the live filter restored.

- [ ] **Step 3: Update docs**

Document `fb_edit_btm`, the 30-tool count, the dry-run/rollback guarantees, and that tier-list writes are C2b.

- [ ] **Step 4: Verify and commit**

Run build, unit, contract, and the live test. Commit docs and the live test.

---

## C2b: Tier-list writes

### Task 4: Tier-list write bridge and types

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/tiering.ts`
- Test: `tests/contract/tier-write.test.ts`

**Interfaces:**
- Produces: `TierListEditOp`, `TierListEditInput`, `TierListEditChange`, `TierListEditResult`.
- Produces bridge method `applyTierListEdits(tierListId, ops, options)`.
- Op shapes: `move|add` with `items`, `targetTier`, optional `targetEntryId`; `remove` with `items`; `lock` with `items`, `locked`.

- [ ] **Step 1: Write failing contract tests**

Cover: move between tiers, add, remove to the hidden tier when present, remove from the list when absent, remove a locked item from a hidden-less list and reload, lock/unlock, ambiguous target tier with and without `targetEntryId`, unknown item, stale revision, duplicate item, dry run, exception rollback, postcondition rollback, empty BTM target tier, and redundant-layer no-op restore.

- [ ] **Step 2: Implement panel resolution and validation**

In the bridge, read `CustomSet.getGlobalSetGroupManager().groups[String(tierListId)]`. Reject a missing group with `TIER_LIST_NOT_EDITABLE`. Resolve the target panel by `targetEntryId` or unique `tierTagTier`; return `TIER_TARGET_AMBIGUOUS` with candidate `entryId`s when a tier has multiple panels.

- [ ] **Step 3: Implement the operations**

Use the real manager methods: `deleteValue_AndFilter(items, true)` then `addValue_AndFilter(items, targetPanel.id, undefined, false)` for lock-preserving moves; `addValue_AndFilter` for adds; move to `dedicatedHiddenPanelId` for removes when present; `deleteValue_AndFilter(items, false)` otherwise; `lockItem` plus `updateChanges()` for lock ops.

- [ ] **Step 4: Add postconditions and dry-run restore**

Compare panel placements and lock maps before/after; only requested items may change. Compare auto-save change keys; allow only `BaseType`/`BaseTypeLock` changes whose item belongs to the target tier list. Restore before on failure or dry run.

- [ ] **Step 5: Extend `TieringEditor` and Zod schemas**

Add `editTierList` with the same revision/saveState checks as `editBtm`.

- [ ] **Step 6: Run contract tests and commit**

Run the focused contract test, then build. Commit the bridge and schemas.

### Task 5: Session, MCP tool, fake app, and live acceptance

**Files:**
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/tier-write.test.ts`
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/unit/mcp-tools.test.ts`
- Modify: `tests/contract/mcp-stdio.test.ts`
- Modify: `tests/live/tiering.test.ts`
- Modify: docs and skill copies.

**Interfaces:**
- Produces: `FilterBladeSession.editTierList(input): Promise<TierListEditResult>`.
- Produces: MCP tool `fb_edit_tier_list`.
- Produces: tool count 31.

- [ ] **Step 1: Write failing registration tests**

Assert the new tool, the 31-tool count, and forwarding of `tierListId`, ops, `dryRun`, and idempotency key.

- [ ] **Step 2: Implement `editTierList`**

Use the shared `editTiering` journal path with tool `fb_edit_tier_list` and request hash `{tierListId, ops, dryRun}`.

- [ ] **Step 3: Add the MCP tool**

Register the discriminated union for `move|add|remove|lock`, with top-level `tierListId`.

- [ ] **Step 4: Extend the fake app**

Add a minimal `CustomSet` group manager backed by the existing tier lists, with panel values, `moveValue_AndFilter`, `addValue_AndFilter`, `deleteValue_AndFilter`, `getCurrentPanelForBaseType`, `updateChanges`, and a hidden panel. Persist `BaseType`/`BaseTypeLock` changes into `saveStateContent` so revisions and rollback are observable.

- [ ] **Step 5: Run unit and contract tests**

Run: `npm.cmd run build; npm.cmd run test:unit`
Run: `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`
Expected: all pass; 31 tools.

- [ ] **Step 6: Add live tier-list acceptance**

Use `1000016` (Uniques). Dry-run moving a disposable base type between two tiers, apply, move it back, and restore the pre-edit snapshot. Confirm the final content fixpoint equals the baseline and no operation is open.

- [ ] **Step 7: Update docs and commit**

Document the new tool, limitations (no create/delete tier), and the exact lock-preserving move semantics. Commit the slice.

---

## Self-Review

- Spec coverage: C2a and C2b cover all proposed write operations except create/delete tier and rule-condition edits, which are explicitly deferred.
- Type consistency: both tools return `{revision, changes, snapshot, dryRun, operationId}`; both bridge methods accept `{expectedRevision, dryRun, opId}`.
- Safety: every path pre-validates, snapshots, checks postconditions, and restores on failure.
- Tests: contract tests own validation/rollback; live tests own real page behavior and content restoration.
