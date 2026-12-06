# Stage D5 — Tier-Entry Lifecycle Implementation Plan

> **Status (2026-12-05): implemented and live-verified. Add/rename/remove tier entries; non-empty removal requires moving items with `fb_edit_tier_list` first.** FilterBlade's "Add tier" button calls `ElementAdder_Tier.addTier()`, creating a new tier entry/panel, not a new fixed `t1/t2` level. Fixed tier panels can be renamed through `CustomUserEntryDisplayName` (verified live); fixed tiers cannot be deleted. New tier entries persist as a `tier` add change. Non-empty removal is refused because `CustomSetManager.deletePanel` drops the panel's items; the caller must move them first. `moveEntriesTo` is deferred; `reorderTier` is UI-only and not exposed. Bridge `v58`, 36 tools. Live `the golden filter` add → rename → remove passed with matching canonical save content and no open operation; contract, unit, and full contract suites pass.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add safe create/rename/remove operations for tier entries in a loaded tier list, without ever dropping items or touching fixed tier levels destructively.

**Architecture:** New `fb_edit_tier_structure` tool with one op per call: `addTier`, `renameTier`, `removeTier`. The bridge resolves the tier-list builder/panel through `CustomSet.getGlobalSetGroupManager()` and `ElementAdder_Tier`; add uses `elementAdder.addTier()`, rename uses `ConditionalChange.createChangeValue("CustomUserEntryDisplayName", ...)`, remove uses `elementAdder.removeTier(index)` only after proving the panel is empty and custom. The session reuses the `editTiering`/`editCustomRule` journal, snapshot, dry-run, idempotency, and rollback path. Dry runs validate without mutating the filter.

**Tech Stack:** TypeScript, Node test runner, Zod, CDP, FilterBlade `ElementAdder_Tier`, `CustomSet`, `ConditionalChange`, `TierChange`.

**Spec:** `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`

## Global Constraints

- Every mutation requires `expectedRevision`; supports `dryRun`; writes a pre-snapshot; verifies a postcondition; restores on failure; journals the operation; holds the mutation lock.
- Stage D writes require the filter loaded in Customize; otherwise `CUSTOMIZER_NOT_LOADED`. Never auto-load.
- `addTier` only targets a non-hidden tier-list builder selected by `tierListId` (+ optional `builderName`) and creates an empty custom tier entry. Return `createdEntryId`, `builderName`, and the display name.
- `renameTier` accepts a tier entry in the tier list panel map, including fixed tiers, and writes only `CustomUserEntryDisplayName`. It must not move items or change tier tags.
- `removeTier` only removes a custom tier entry present in the non-hidden `ElementAdder_Tier.currentEntries`. Fixed tier entries, the dedicated hidden panel, and entries outside the adder are rejected. A non-empty panel returns `TIER_NOT_EMPTY` with its items; the caller must move them with `fb_edit_tier_list` and retry.
- `reorderTier` is not exposed; GUI order is UI-only. `moveEntriesTo` is deferred.
- Tool count becomes 36. Bump the bridge version for every bridge-source change. Update README, both SKILL copies, stdio/tool tests, and docs.
- Live tests must restore the pre-test save content, leave no test tier entry, and leave no pending operation.

## Review Focus

- Adding a tier entry must create exactly one `tier` add change and one panel; a reload must not add or drop changes.
- Renaming a fixed tier must update the panel title and persist as one conditional change; no item placement or lock changes.
- Removing a non-empty tier must fail before mutation and list the items; no panel/item may disappear.
- Removing a custom empty tier must leave no `tier` or conditional changes for its entry and no stale panel.
- Dry runs and failures must leave the revision and save content unchanged; hidden/fixed tier removal must fail closed.

---

### Task 1: Add tier-entry tool and `addTier`

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/contract/fake-app/index.html`
- Create: `tests/contract/tier-structure.test.ts`
- Modify: `tests/unit/mcp-tools.test.ts`

**Interfaces:**

```ts
export type TierStructureOp =
  | {op: "addTier"; name?: string; builderName?: string}
  | {op: "renameTier"; entryId: string | number; name: string}
  | {op: "removeTier"; entryId: string | number};

export type TierStructureEditInput = {
  tierListId: string | number;
  ops: TierStructureOp[];
  expectedRevision: string;
  dryRun?: boolean;
  idempotencyKey?: string;
};

export type TierStructureEditResult = {
  revision: string;
  changes: TierStructureChange[];
  createdEntryId?: string | null;
  snapshot: string;
  dryRun: boolean;
  operationId: string;
};
```

- MCP tool `fb_edit_tier_structure` forwards `tierListId`, `ops`, `expectedRevision`, `dryRun`, `idempotencyKey`.
- Bridge `applyTierStructureEdits(tierListId, ops, options)` returns `{data: {beforeRevision, revision, changes, createdEntryId?, dryRun, saveState}}` or `{error}`.

- [x] **Step 1: Write the failing contract tests**

Create `tests/contract/tier-structure.test.ts` with a loaded fake app and:
- dry-run add returns `dryRun: true`, a deterministic/absent created ID, unchanged revision, and no new panel;
- add creates a tier entry, one panel, one `tier` add change, and optional name;
- duplicate/unknown tier list rejects with `TIER_LIST_NOT_EDITABLE` / `TIER_TARGET_NOT_FOUND`;
- rename a fixed tier entry updates the panel name and writes one conditional change;
- remove an empty custom tier entry removes the panel and all changes for its entry;
- remove non-empty rejects with `TIER_NOT_EMPTY` and lists the items;
- remove fixed/hidden rejects with `TIER_STRUCTURE_UNSUPPORTED`;
- stale revision and unloaded customizer reject before mutation.

- [x] **Step 2: Run the contract test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test --test-concurrency=1 tests/contract/tier-structure.test.ts`
Expected: FAIL because the tool/bridge methods are absent.

- [x] **Step 3: Extend the fake app**

Add a fake non-hidden tier builder for tier list `1000016` with an `ElementAdder_Tier`-like `currentEntries`/`childElements`, `addTier()`/`removeTier(index)`, and a panel in `CustomSet.getGlobalSetGroupManager().groups["1000016"].panels`. The fake `addTier` creates a conditional entry, pushes it to `filterEntries`/`customEntries`, creates a panel with an empty `value`, and adds a `tier` add change. The fake `removeTier` removes the entry, panel, and all changes.

- [x] **Step 4: Implement types, session, bridge, tool**

Add the types above. Add `FilterBladeSession.editTierStructure` using the existing journal/snapshot/mutation-lock path and `TierStructureEditResult`. Add bridge `applyTierStructureEdits` with `addTier` first: resolve the non-hidden builder (`tierListId` and optional `builderName`), validate `name`, call `adder.addTier()`, apply `CustomUserEntryDisplayName` if provided, verify the entry/panel/tier change, and return. Dry-run validates and returns `createdEntryId: null` without mutation. Raise the bridge (final: `v58` / `__fbBridge_v58`); add the MCP tool; tool count becomes 36.

- [x] **Step 5: Run contract and unit tests**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test --test-concurrency=1 tests/contract/tier-structure.test.ts tests/contract/tier-write.test.ts tests/contract/custom-rules.test.ts`
Run: `npm.cmd run test:unit`
Expected: PASS; tool-count assertions updated to 36.

- [x] **Step 6: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/bridgeSource.ts src/filterblade/session.ts src/mcp/tools.ts tests/contract/fake-app/index.html tests/contract/tier-structure.test.ts tests/unit/mcp-tools.test.ts
git commit -m "feat: add tier entry tool"
```

---

### Task 2: Rename tier entries

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/tier-structure.test.ts`

- [x] **Step 1: Add failing rename tests**

Cover a fixed tier entry (for example `355`) and a newly added custom tier entry. Assert the panel `filterEntry.getDisplayName()` changes, exactly one `conditional` change with ident `CustomUserEntryDisplayName` appears, no tier placement/lock change appears, and the original name restores after a revert.

- [x] **Step 2: Implement `renameTier`**

Resolve the panel by `entryId` in `CustomSet.getGlobalSetGroupManager().groups[tierListId].panels`. Reject missing/ambiguous/hidden panels. Validate the name with `validRuleName`. Apply `ConditionalChange.createCustomUserEntryDisplayName` (or `ConditionalChange.createChangeValue`) through `changeStorage.addAndApplyChange`; verify the display name and that only the target conditional key changed. Dry-run returns the change without mutation.

- [x] **Step 3: Run the contract test and commit**

Run the tier-structure contract. Expected: PASS.

```bash
git add src/filterblade/bridgeSource.ts tests/contract/tier-structure.test.ts
git commit -m "feat: rename tier entries"
```

---

### Task 3: Remove empty custom tier entries

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/tier-structure.test.ts`
- Create: `tests/live/tier-structure.test.ts`

- [x] **Step 1: Add failing removal tests**

Cover:
- remove empty custom entry: panel gone, entry gone, no `tier`/conditional changes for it, unrelated placements/locks unchanged;
- remove non-empty: `TIER_NOT_EMPTY` with `items` and no mutation;
- remove fixed tier: `TIER_STRUCTURE_UNSUPPORTED`;
- remove hidden panel: `TIER_STRUCTURE_UNSUPPORTED` / `TIER_HIDDEN_NOT_DELETABLE`;
- dry-run remove: unchanged revision and no removal.

- [x] **Step 2: Implement `removeTier`**

Resolve the custom entry through the non-hidden `ElementAdder_Tier.currentEntries`. Reject fixed/hidden/element-adder-missing entries. Find the panel and its `value`; if non-empty return `TIER_NOT_EMPTY` with items and no mutation. Otherwise call `adder.removeTier(index)` and verify: entry absent from `filterEntries`/`collection`/`accessCluster`/`currentEntries`, child absent, no conditional keys for the entry, no unrelated panel placement/lock changes. Dry-run returns the removal change without mutation. Failure restores the pre-state.

- [x] **Step 3: Add the loaded live test**

The live test:
1. picks tier list `1000016`;
2. captures the pre-state and panel count;
3. adds a tier entry named `D5 Live Tier`;
4. verifies the new panel and name;
5. renames it to `D5 Live Tier Renamed` and verifies;
6. attempts removal with a synthetic non-empty item list only if it can be done without changing the user's items; otherwise assert the empty removal path and the `TIER_NOT_EMPTY` guard through the contract;
7. removes the empty tier entry, verifies it disappears, and asserts the save content matches the pre-test content (or restores via snapshot if the UI keeps a stale panel);
8. leaves `pendingOperation === null`.

- [x] **Step 4: Run live and commit**

```powershell
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/tier-structure.test.ts
```

```bash
git add src/filterblade/bridgeSource.ts tests/contract/tier-structure.test.ts tests/live/tier-structure.test.ts
git commit -m "feat: remove empty tier entries"
```

---

### Task 4: Docs, verification, and D5 close

**Files:**
- Modify: `README.md`, `skill/SKILL.md`, `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/live-acceptance-report.md`
- Modify: `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`
- Modify: `docs/superpowers/plans/2026-12-05-stage-d5-tier-entry-lifecycle.md`

- [x] **Step 1: Update docs**

Record: tier entries/panels are addable; fixed tiers are renameable but not deletable; non-empty removal requires `fb_edit_tier_list` first; `moveEntriesTo` and `reorderTier` are deferred; `reorderTier` is UI-only; bridge `v58`; 36 tools.

- [x] **Step 2: Full verification**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/tier-structure.test.ts
```

- [x] **Step 3: Commit**

```bash
git add README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/live-acceptance-report.md docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md docs/superpowers/plans/2026-12-05-stage-d5-tier-entry-lifecycle.md
git commit -m "docs: record d5 tier entry lifecycle"
```

---

## Self-Review Checklist

- [x] Add creates exactly one tier entry/panel and one add change.
- [x] Rename works for fixed and custom tier entries and only writes the display-name change.
- [x] Non-empty removal fails before mutation and lists items; empty removal leaves no orphan changes.
- [x] Fixed/hidden tier removal fails closed.
- [x] Dry runs do not mutate; failures restore; live test leaves no test entry and no pending operation.
- [x] Tool count is 36; bridge and docs are current.

## Completion record (2026-12-05)

- Implementation landed together because the live recon and direct bridge probe exercised all three
  ops before the contract fake app existed. `applyTierStructureEdits` uses `v58`; the original plan
  said `v51`/`v52`, and the final bump includes the `CUSTOMIZER_NOT_LOADED` gate.
- Contract: `tests/contract/tier-structure.test.ts` covers dry-run add, add, HTML-special names,
  unknown list, hidden builder, batch rejection, fixed/custom rename, reload persistence and change
  counts, fixed/hidden rejection with a fixed entry present in the adder, non-empty rejection and
  recovery, postcondition/throw rollback, snapshot revert, panel disappearance, placement/lock
  preservation, stale revision, unloaded Customize, `NAME_INVALID` without an open operation, and
  no open operations.
- Unit: 110/110; full contract: 156/156; live `tests/live/tier-structure.test.ts` passes on app
  `1.1.7051`.
- Safety: add accepts only `skipInitialEntry === true` tier builders; rename/remove accept only fixed tier tags
  or tier-builder-owned entries, so custom-rule groups cannot be mutated through this tool. The
  bridge compares raw display names and rejects unrelated conditional/non-conditional changes.
- Live evidence: add/rename/remove restored the canonical save content; no test tier entry remained.
  Fixed-tier rename was verified by a direct live probe during recon; the final live test renames a
  custom tier entry.
- The fake app now htmlifies display names like the real app, materializes tier add changes on reload,
  and injects postcondition/throw faults so rollback paths are exercised.
