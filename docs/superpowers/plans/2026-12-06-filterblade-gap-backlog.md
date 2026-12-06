# FilterBlade Gap Backlog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the remaining feasible FilterBlade MCP gaps while keeping app-level limitations documented and blocked.

**Architecture:** Extend the existing bridge/session/tool pattern. Every mutation stays revision-bound with dry-run, snapshots, postconditions, and rollback. Read-only tools never mutate the filter.

**Tech Stack:** Node.js 22, TypeScript, Zod, MCP SDK, CDP bridge, node:test.

**Spec:** This plan is the task tracker for the user-supplied gap list after commit `66cc96b`.

## Global Constraints

- Work on `stage-a`; run `npm.cmd run build`, `npm.cmd test`, and contract tests with `FILTERBLADE_CONTRACT=1`.
- Live tests need `FILTERBLADE_LIVE=1 FILTERBLADE_CDP_PORT=52629`; never leave user data changed.
- Preserve exact revision, dry-run, journal, snapshot, postcondition, and rollback behavior.
- Do not claim app-impossible operations work.
- Keep `README.md`, `skill/SKILL.md`, and `.opencode/skills/poe2-lootfilter/SKILL.md` synchronized.
- Update the tool count and MCP stdio test whenever a tool is added.

## Review Focus

- BTM/tier mutations must not leave partial state after a failed postcondition.
- Lint must not crash on inactive, frozen, or malformed rules.
- File comparison must not read outside the project root.
- Single-strictness export must not change the working strictness.
- Non-empty tier removal must preserve item placements and locks in the target tier.

---

## Backlog Status

### Blocked by FilterBlade design (do not implement)

- [x] Fixed tier create/delete â€” base-filter comment metadata; `TIER_FIXED_NOT_STRUCTURAL`.
- [x] Fixed tier reorder â€” not in `ElementAdder`; no persisted order.
- [x] Section metadata writes â€” Structure-screen edits are not persisted.
- [x] Appearance/conditions for tier/section/filler/comment entries â€” read-only entry kinds.
- [x] BTM layer create/duplicate/rename â€” one merged layer per BTM.
- [x] BTM base types outside the accepted set â€” dropped on reload; `BASE_TYPE_NOT_IN_BTM`.
- [x] Native undo/redo â€” snapshots and `fb_revert` cover the need.

### Feasible tasks

- [ ] Task 1: full lint/validator extension (condition limits done; duplicate-action/empty/duplicate-BaseType pending).
- [x] Task 2: single-strictness export.
- [x] Task 3: non-empty tier removal with move mode.
- [x] Task 4: diff two save files.
- [x] Task 5: tier-list lifecycle discovery - blocked: `TierListData` exposes only `addEntryToTierList`/`removeFromTierList`; no create/delete/duplicate API or save change type.
- [x] Task 6: text import discovery - blocked: FilterBlade accepts `.filterBladeSaveFile` and option files, not raw `.filter` text.
- [x] Task 7: filter version migration discovery - blocked/operational: requires a new option/filter baseline (`golden:update`) and is not a bridge mutation.
- [ ] Task 8: modules/presets discovery — PresetManager and PresetBrowserUI exist; listing/applying needs a separate design (async preset fetch, user group ordering, no live modules loaded).
- [ ] Task 9: theme editor discovery.
- [ ] Task 10: Auto-Adjust for Build discovery.
- [ ] Task 11: Upload Option File discovery.
- [ ] Task 12: simulation history/price/economy extension discovery.
- [ ] Task 13: custom sound management discovery.
- [ ] Task 14: public filter import discovery.
- [ ] Task 15: automatic backup scheduling design.

### Operational tasks needing permission

- [ ] Task 16: refresh golden baseline after site update `0.10.4a.2026.340.9` (needs explicit permission).
- [ ] Task 17: live-cloud test My Filters rename/duplicate (creates/deletes real cloud entries).

---

### Task 1: Full lint/validator extension

**Files:**
- Modify: `src/filterblade/types.ts` (new `LintIssue` codes)
- Modify: `src/filterblade/bridgeSource.ts` (`lintFilter`)
- Modify: `src/filterblade/session.ts` (schema)
- Modify: `src/mcp/tools.ts` (description)
- Test: `tests/contract/bridge.test.ts`, `tests/live/entries.test.ts`

**Interfaces:**
- Produces: new issue codes `DUPLICATE_ACTION`, `CONDITION_LIMIT`, `EMPTY_RULE`, `RULE_AFTER_CATCHALL` (existing `UNREACHABLE_RULE` remains), `DUPLICATE_BASE_TYPE`, `CONDITION_LINE_LIMIT`.

- [ ] Add duplicate-action detection (same style/action lines with different conditions) as warning.
- [ ] Add empty-rule detection (no conditions and no meaningful action) as warning.
- [x] Add condition-count and condition-line limits (`maxConditions`, `maxConditionLines`).
- [ ] Add duplicate BaseType values inside one condition as warning.
- [x] Extend the Zod schema and docs.
- [x] Run unit/contract/live checks (`CONDITION_LIMIT`/`CONDITION_LINE_LIMIT` live).

**Ruling:** lint checks run inside the injected bridge and are covered by contract/live lint tests rather than a new pure module, because the bridge must stay self-contained. Each new code gets a fixture/live scenario before implementation.

### Task 2: Single-strictness export

**Files:**
- Modify: `src/filterblade/exporter.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Test: `tests/contract/export.test.ts` if present, otherwise `tests/unit/mcp-tools.test.ts`

**Interfaces:**
- Produces: `fb_export_strictness({strictness, path?}) -> {strictness, path, revision}`; read-only with respect to the working strictness.

- [ ] Reuse `exportVariants` with a one-level filter.
- [ ] Add session and tool; keep `fb_export_all`.
- [ ] Verify the working strictness is unchanged after export.
- [ ] Update docs and tool count.

### Task 3: Non-empty tier removal with move

**Files:**
- Modify: `src/filterblade/types.ts` (`removeTier` move fields)
- Modify: `src/filterblade/bridgeSource.ts` (`applyTierStructureEdits`)
- Modify: `src/mcp/tools.ts`
- Test: `tests/contract/tier-structure.test.ts`, `tests/live/tier-structure.test.ts`

**Interfaces:**
- Produces: `removeTier` accepts `mode: "move"` plus `moveToEntryId` or `moveToTier`; dry-run lists items and target.

- [ ] Resolve target panel (explicit entry/tier, else hidden panel).
- [ ] Move each item preserving lock, then remove the tier.
- [ ] Postcondition: items only in target; removed tier has no entries/changes; other placements unchanged.
- [ ] Dry-run and live test.

### Task 4: Diff two save files

**Files:**
- Modify: `src/filterblade/session.ts` (`diffFiles`)
- Modify: `src/mcp/tools.ts`
- Test: `tests/unit/session-page-operations.test.ts`

**Interfaces:**
- Produces: `fb_diff_files({left, right}) -> {changes, text}`; paths must stay inside the project root.

- [ ] Read both files with `readSaveStateFile`/`assertInsideProject`.
- [ ] Reuse `diffSaveStates` and `textDiffOfChanges`.
- [ ] Add tool and tests for path traversal rejection.

### Task 5: Tier-list lifecycle discovery

- [ ] Inspect `TierListContainer`, `TierListToolBar`, and tier-list save changes for create/delete/duplicate.
- [ ] Implement only if it persists across reload; otherwise record the blocker.

### Tasks 6-15: Discovery before implementation

Each task starts with a read-only live probe and ends with either a small tool or a documented blocker. Do not guess APIs.

### Tasks 16-17: Permission-gated

Do not run until the user explicitly approves cloud writes or golden baseline changes.


