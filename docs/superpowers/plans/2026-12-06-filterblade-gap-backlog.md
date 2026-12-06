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

- [x] Task 1: full lint/validator extension (condition limits, duplicate actions, duplicate BaseType values). Empty-rule check ruled redundant: a condition-less Show/Hide is a legitimate catch-all, and rules after it are already `UNREACHABLE_RULE`.
- [x] Task 2: single-strictness export.
- [x] Task 3: non-empty tier removal with move mode.
- [x] Task 4: diff two save files.
- [x] Task 5: tier-list lifecycle discovery - blocked: `TierListData` exposes only `addEntryToTierList`/`removeFromTierList`; no create/delete/duplicate API or save change type.
- [x] Task 6: text import discovery - blocked: FilterBlade accepts `.filterBladeSaveFile` and option files, not raw `.filter` text.
- [x] Task 7: filter version migration discovery - blocked/operational: requires a new option/filter baseline (`golden:update`) and is not a bridge mutation.
- [x] Task 8: modules/presets discovery — `PresetManager`/`PresetBrowserUI` exist and expose `getPresets`/`getChangesFromPreset`; listing/applying needs a separate design and a valid backend token. Live probe returned 401 `unauthorized`.
- [x] Task 9: theme editor discovery — `styleEditor` and `StyleChange`/`DynamicChange` are the storage model. Custom theme edits are already reachable through appearance/bulk edits; a dedicated Theme-editor tool would duplicate them, so no new tool.
- [x] Task 10: Auto-Adjust for Build discovery — no exposed `AutoAdjust`/`Build` API in `gFilterBlade` or `StartScreen`; the workflow is UI/remote-build driven, not a bridge operation.
- [x] Task 11: Upload Option File discovery — the UI uses a hidden file input (`filterFileInput`) and `init_FilterUpload`; transferring a local file needs CDP `DOM.setFileInputFiles` and a separate safety design. Not implemented.
- [x] Task 12: simulation history/price/economy discovery — `fb_simulate` already covers rule matching; `filterData`/`lootSimulator` expose no price/economy fields. Advanced simulator UI remains out of scope.
- [x] Task 13: custom sound management discovery — `downloadScreen` lists/downloads custom sounds; upload is UI-driven and needs local file transfer. Not implemented.
- [x] Task 14: public filter import discovery — `BackendFacade.getAllProfileSaveStates_Public`/`getManyProfileSaveStates` exist; requires a valid OAuth token and a separate import design. Live probe hit 401.
- [x] Task 15: automatic backup scheduling design — local snapshots and cleanup already exist; scheduling belongs to the host (agent automation/cron), not the FilterBlade bridge. No server timer.

### Operational tasks needing permission

- [x] Task 16: refresh golden baseline after site update `0.10.4a.2026.340.9` — golden fixture and all seven expected files updated.
- [x] Task 17: live-cloud test My Filters create/update/load/rename/duplicate/delete — passed after manual re-login. Bridge now tolerates FilterBlade's UI list-ref error and returns the backend-assigned saveStateName/iterationCount instead of the locally generated values.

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

---

## Second Gap Pass

- [x] Task 18: Presets / User-created Modules — blocked: `PresetManager` caches by ID and `PresetBrowserUI.screenAction` needs a browser instance with `requestPresetsFromServer`; no such instance is reachable from `gFilterBlade`/`window`. Needs UI automation or a new app hook.
- [x] Task 19: Public filter import — blocked: `BackendFacade.getAllProfileSaveStates_Public` requires user/platform/is_preset and returns one user's public saves, not a global search; import design needs a stable public identifier.
- [x] Task 20: Upload Option File — blocked by safety/file-transfer design: hidden `filterFileInput` needs CDP `DOM.setFileInputFiles`, and option-file replacement changes base data.
- [x] Task 21: Custom sound upload/management — blocked by the same local-file transfer problem; only existing sound selection is supported.
- [x] Task 22: Auto-Adjust for Build — no exposed `AutoAdjust`/`Build` API; UI/remote-build workflow only.
- [x] Task 23: Full Simulate screen — out of scope: no price/economy fields in `filterData`/`lootSimulator`; `fb_simulate` covers deterministic rule matching.
- [x] Task 24: Theme editor — no new tool: custom theme edits are `StyleChange`/`DynamicChange`, already reachable through appearance/bulk edits; a dedicated theme operation would duplicate them.
- [x] Task 25: Create empty filter / raw custom filter upload — blocked: FilterBlade accepts save/option files, not raw `.filter` text; empty-filter creation has no persisted API.
- [x] Task 26: Publish/share-link management — `fb_my_filters_sharing` and `fb_my_filters_set_public`; live-tested publish/unpublish on a temporary cloud entry.
- [x] Task 27: Scheduled automatic backups — host-level design + `scripts/backup-once.ts` and `docs/scheduled-backups.md`.
- [x] Task 28: UI navigation — `fb_navigate` for start/overview/customize/simulate/saveLoad/style/advanced/download.
- [x] Task 29: Diff live filter against an arbitrary save file - `fb_diff_live_file`.
- [x] Task 30: Raw `.filter` import - `fb_import_filter` parses the text directly into `filterData` (bypassing the incompatible option-file customizer tree), snapshots/rolls back, and rebuilds the autosave as the `Custom` base.

### Task 18: Presets / User-created Modules

**Files:** `src/filterblade/bridgeSource.ts`, `session.ts`, `types.ts`, `mcp/tools.ts`, tests.

**Interfaces:** `fb_list_presets({scope})`, `fb_apply_preset({id, dryRun})`, `fb_remove_preset({id})`.

- [ ] Discover `PresetManager.getPresets`, `PresetBrowserUI.screenAction`, `changeStorage.addPresetViaId` and the preset save-state shape.
- [ ] Add read/list tool with official/public/my/active scopes.
- [ ] Add apply/remove with snapshot, revision check, and rollback.
- [ ] Live test only after OAuth is valid; clean up any applied module.

### Task 19: Public filter import

**Interfaces:** `fb_list_public_filters({query,limit})`, `fb_load_public_filter({saveStateName,iterationCount})`.

- [ ] Discover `BackendFacade.getAllProfileSaveStates_Public` arguments and response shape.
- [ ] List public filters with names, game type, base filter, views, tags.
- [ ] Load a selected public filter through the existing load-state path with base-version checks.
- [ ] Live test with a known public filter; do not publish anything.

### Task 20/21: File transfer (Option File, custom sounds)

- [ ] Confirm the hidden input IDs and accepted file types.
- [ ] Add a CDP file-input helper in the browser layer, not the page bridge.
- [ ] Add explicit path validation, size limits, snapshot/restore, and dry-run where possible.
- [ ] If the app cannot persist the upload, record the blocker instead of shipping a UI-only tool.

### Task 22: Auto-Adjust for Build

- [ ] Search the live bundle and UI handlers for build/adjust APIs.
- [ ] Implement only if a stable API exists; otherwise record the blocker.

### Task 23: Full Simulate screen

- [ ] Inventory history, item editor, economy/price data, and visual loot-pile APIs.
- [ ] Extend `fb_simulate` only where it returns deterministic structured data; keep visual UI out of the bridge.

### Task 24: Theme editor

- [ ] Inspect `styleEditor`/`StyleChange` APIs for creating a reusable custom theme.
- [ ] Prefer extending `fb_edit_rules`/`fb_bulk_edit_rules` over duplicating per-rule style logic.
- [ ] Implement a theme-level operation only if it persists as a coherent unit.

### Task 25: Empty filter / raw custom upload

- [ ] Determine whether FilterBlade accepts a raw `.filter` file or only save/option files.
- [ ] Implement empty-filter creation only if it produces a valid save state; otherwise document the blocker.

### Task 26: Publish/share link

- [ ] Inspect `ProfileSaveStateElementUI.generateSharingLink` and backend publish metadata.
- [ ] Add read/update tools for `is_public` and the share link without changing filter content.
- [ ] Live test with a temporary entry; restore/delete it afterwards.

### Task 27: Scheduled backups

- [ ] Document host-level scheduling using the existing `fb_save_state`/snapshot cleanup.
- [ ] Add a repeatable script or automation recipe; do not add a server timer that can outlive the MCP process.

### Task 28: UI navigation

- [ ] Add `fb_navigate({screen})` using `screenSelector.selectDiv` with the supported screen ids.
- [ ] Refuse blocked/unsafe transitions and report the current screen.
- [ ] Test start/overview/customize/simulate/themes/advanced/export/My Filters.

### Task 29: Diff live vs file

- [x] Add `fb_diff_live_file({path})`: read a local save file and compare it to the live state.
- [x] Reuse `diffSaveStates`/`textDiffOfChanges`; path must stay inside the project root.
- [x] Unit test path traversal and live test against a snapshot.

### Task 30: Raw `.filter` import

**Interface:** `fb_import_filter({path, expectedRevision, confirm: "IMPORT"})`.

- [x] Read a project-local `.filter` (5 MB cap, must contain a `Show`/`Hide` rule) and normalize the `# VERSION`/`# TYPE` headers.
- [x] Parse it with `new Filter(new RequestedFile(...), ...)` and swap `gFilterBlade.filterData`. The normal Custom load path reuses the previous option file and fails with `no target found: ?<custom rule>` because uploaded filters have no FilterBlade waypoints.
- [x] Drop the old change groups, rebuild the autosave as the `Custom` base, snapshot before the swap, and restore the full previous state on any failure.
- [x] Unit tests for confirmation, path traversal, and forwarding; live test imports a temporary filter, verifies `Custom`/`Soft`, and restores the previous filter.

The Custom base exposes only the `Soft` strictness and is session-scoped (its text is not in the save state). Export the result with `fb_export_strictness` or save it to My Filters before closing.

## Third Gap Pass: retry the app-level blockers

- [x] Fixed tier create/delete/reorder - blocked. Tiers `t1`,`t2`,... are option/filter comment metadata. `TierChange` only re-assigns items to existing tiers; `ElementAdder_Tier` adds *rules* inside a builder, not new base tiers. `reorderTiers` only stores GUI order for tier lists. Removal is refused with `TIER_FIXED_NOT_STRUCTURAL`.
- [x] Section rename/reorder/create/delete - blocked. Sections are `Comment` entries (`c0.start`); `StructureScreenUI.visualizeCommentEntry` renders them as plain `VisualText`, and no change type or API writes section metadata. Only a raw base replacement can change them.
- [x] Appearance/conditions for tier/section/filler/comment entries - tier entries are catalog entries and already editable by id (for example `Uniques Tier 1`); `Filler`/`Comment` entries have no `ShowHide`/style and the structure screen only renders them as text. `VisualEditor` only exposes SHD/stat editors for real `FilterEntry` objects.
- [x] BTM layer create/duplicate/rename - blocked. `BtmData` has exactly `localLayer` plus preset-derived `presetLayers`; there is no layer lifecycle API. Creating layers is the modules/presets feature (Task 18).
- [x] Base type outside the accepted BTM set - blocked. `matrix.initial_b2t` is the accepted set; `fb_edit_btm` rejects others with `BASE_TYPE_NOT_IN_BTM`, and save migration removes base types that are not in the current BTM definition.
- [x] Tier-list create/delete/duplicate as a whole - blocked. `TierListContainer.tierLists` is keyed by existing group index and creates lists lazily in `addEntryToTierList`; the only public operations are `addEntryToTierList`/`removeFromTierList`.
- [x] Raw `.filter` text import - implemented as Task 30.
- [x] Native undo/redo - blocked. The app exposes no undo/redo or change history; the supported substitute is snapshots plus `fb_revert` (`pre-*` snapshots are written before every mutation).

## Fourth Gap Pass: feature expansion

- [x] Task 31: Presets / user modules - `fb_list_presets`, `fb_apply_preset`, `fb_remove_preset`; live-tested apply/remove of an official module.
- [x] Task 32: Theme editor as a first-class object - `fb_list_custom_themes`, `fb_get_theme`, `fb_create_theme`, `fb_edit_theme`, `fb_delete_theme`, `fb_rename_theme`; live-tested create/edit/rename/delete.
- [x] Task 33: MCP-level undo/redo - persistent `fb_undo`/`fb_redo` over the snapshot history; live-tested on a theme mutation.
- [x] Task 34: Explain item - `fb_explain_item` parses item copy text with `ItemReCreator` and returns the winning rule plus later matches.
- [x] Task 35: Cloud diff and cloud export - `fb_diff_cloud` and `fb_my_filters_export`; live-tested against a temporary cloud entry.
- [x] Task 36: Custom sound upload/list/remove/export - `fb_list_custom_sounds`, `fb_upload_custom_sound`, `fb_remove_custom_sound`, `fb_export_custom_sounds`; live-tested.
- [x] Task 37: Option file import/export - `fb_export_option_file` and `fb_import_option_file`; live-tested round-trip.
- [x] Task 38: Bulk operations - `fb_bulk_edit_custom_rules` now supports `setTarget`/`setPriority`; tier-list/BTM bulk edits use the CSV import tools.
- [x] Task 39: Lint v2 - `LOW_CONTRAST`, `DUPLICATE_STYLE`, `TIER_LIST_DUPLICATE_BASE`, `BTM_MULTI_TIER`, plus condition evidence on `SHADOWED_RULE`.
- [x] Task 40: Filter statistics - `fb_get_filter_stats`; live-tested.
- [x] Task 41: Tier list / BTM CSV - export and dry-run import tools for both; live-tested.
- [x] Task 42: Snapshot management - `fb_prune_snapshots`, `fb_tag_snapshot`, `fb_restore_latest`, `fb_export_snapshot`; live-tested list/tag/prune-dry-run/export.
- [x] Task 43: Public filter search - implemented after probing `profileSaveStates/browse` with `is_preset:false`; `fb_list_public_filters` and `fb_load_public_filter` live-tested.
- [x] Task 44: Full Simulate/economy discovery - blocked/out of scope: no price/economy fields are exposed by `LootSimulator`; history/visual pile methods are UI-bound. `fb_simulate`/`fb_explain_item` cover deterministic matching.

### Task 31: Presets / user modules

- [ ] Probe `ChangeStorage.getPresetMetaDataList`, `addPresetViaId`, `applyPresets`, and preset save-state shapes without opening the UI.
- [ ] Add `fb_list_presets`, `fb_apply_preset`, and `fb_remove_preset` with snapshot/rollback and `dryRun`.
- [ ] Live-test with a temporary user module and remove it afterwards.

### Task 32: Theme editor

- [ ] Probe `StyleEditor.styleCombiEditor` and `DynamicChange("manageStyleCombi")` add/remove/rename operations.
- [ ] Add `fb_list_custom_themes`, `fb_create_theme`, `fb_rename_theme`, `fb_delete_theme`, and `fb_get_theme`.
- [ ] Extend bulk editing to apply a theme to selected rules; keep per-rule overrides explicit.
- [ ] Test create/apply/delete with snapshot and rollback.

### Task 33: Undo/redo

- [ ] Track snapshot ids for every committed mutation (including the pre-mutation snapshot).
- [ ] Add `fb_undo` and `fb_redo` that walk the local snapshot history with revision checks.
- [ ] Clear the redo stack on a new mutation; persist enough state to survive a server restart.
- [ ] Unit-test multi-step undo/redo and live-test against a temporary edit.

### Task 34: Explain item

- [ ] Probe item-text parsing and `FilterSearch.initSearchByItem`.
- [ ] Add `fb_explain_item({itemText})` returning the matched rule, condition lines, style, and all later shadowed matches.
- [ ] Unit-test parsing failures and live-test with a generated simulator item.

### Task 35: Cloud diff/export

- [ ] Add `fb_diff_cloud({saveStateName})` comparing the cloud state to the live filter.
- [ ] Add `fb_my_filters_export({saveStateName, path})` writing a project-local save file.
- [ ] Live-test against a temporary cloud entry; delete it afterwards.

### Task 36: Custom sounds

- [ ] Probe `CustomSoundFileSetup` upload data format and `DownloadScreen` sound collection.
- [ ] Add `fb_list_custom_sounds`, `fb_upload_custom_sound`, `fb_remove_custom_sound`, and `fb_export_custom_sounds`.
- [ ] Enforce size/name validation and document that sound data is session-scoped.

### Task 37: Option file

- [ ] Probe `handleCustomFile(text, "option")` and option-file version checks.
- [ ] Add `fb_import_option_file` with expected revision, snapshot, validation, and rollback.
- [ ] Add `fb_export_option_file` only if the live option file can be serialized reliably.

### Task 38: Bulk operations

- [ ] Add bulk custom-rule tier/target assignment by query or section.
- [ ] Add bulk condition edits (set/remove the same condition on many rules).
- [ ] Add bulk tier-list base-type moves and bulk BTM assignment by class/query.
- [ ] Keep every batch under the existing 500-target cap and support `dryRun`.

### Task 39: Lint v2

- [ ] Add `LOW_CONTRAST` using text/background luminance.
- [ ] Add `DUPLICATE_STYLE` for identical full styles across distinct rules in one section.
- [ ] Add `TIER_LIST_DUPLICATE_BASE` and `BTM_MULTI_TIER`.
- [ ] Add `SHADOWED_RULE` evidence for a later `Show` that an earlier unconditional rule always captures.
- [ ] Keep every check bounded and report a truncation flag.

### Task 40: Filter statistics

- [ ] Add `fb_get_filter_stats`: entry counts by kind/dataType/section, visible/hidden, style/sound/effect usage, unique base types, compiled size, and change count.
- [ ] Keep it read-only and revision-stable.

### Task 41: CSV tier list / BTM

- [ ] Add `fb_export_tier_list_csv` and `fb_import_tier_list_csv` with dry-run.
- [ ] Add `fb_export_btm_csv` and `fb_import_btm_csv` with dry-run.
- [ ] Validate headers, unknown base types, duplicate rows, and tier bounds before writing.

### Task 42: Snapshot management

- [ ] Add `fb_prune_snapshots({keep, dryRun})` preserving open-operation snapshots.
- [ ] Add `fb_tag_snapshot({snapshotId, label})`.
- [ ] Add `fb_restore_latest` and `fb_export_snapshot`.
- [ ] Unit-test retention and live-test restore/export.

### Task 43: Public filter search discovery

- [ ] Probe `BackendFacade.getAllProfileSaveStates_Public` with the live OAuth token and document the exact request/response.
- [ ] Implement a list/load tool only if a stable public identifier and search scope exist.

### Task 44: Full Simulate/economy discovery

- [x] Inventory `LootSimulator` history, item editor, price/economy, and loot-pile APIs.
- [x] Extend `fb_simulate` only with deterministic structured fields; leave visuals out of the bridge.

## Fifth Gap Pass: workflow and quality

- [x] Task 45: Save the current changes as a user module (`fb_save_preset` / `fb_delete_preset`); live-tested create/list/delete.
- [x] Task 46: Edit cloud metadata without overwriting content (`fb_my_filters_set_metadata`); live-tested description/tags.
- [x] Task 47: Lint v3 and auto-fix (`MISSING_CUSTOM_SOUND`, `INVALID_STYLE_COMBO`, `EMPTY_BASE_TYPE_LIST`, `fb_fix_lint` for custom rules).
- [x] Task 48: Search rules/conditions and find base-type coverage (`fb_search_rules`, `fb_find_base_type`).
- [x] Task 49: Preview compiled filter text by strictness (`fb_preview_filter`).
- [x] Task 50: Export/import custom themes as JSON (`fb_export_theme`, `fb_import_theme`).
- [x] Task 51: Bundle export/import as a ZIP archive - blocked/deferred: no built-in cross-platform ZIP writer and adding a dependency is out of scope; `fb_export_all` + `fb_export_theme` + `fb_export_option_file` + `fb_export_custom_sounds` form a directory bundle.
- [x] Task 52: Bulk style/visibility for all rules in a catalog section (`fb_bulk_edit_rules` now combines catalog and custom targets).
- [x] Task 53: Cloud cleanup/prune with local backups (`fb_my_filters_prune`); live-tested dry-run.
- [x] Task 54: Diagnostics/doctor (`fb_doctor`); live-tested.
- [x] Task 55: Apply a selective save-file patch - blocked: FilterBlade applies whole save states; no safe changes-only patch path exists.
- [x] Task 56: Preset/public filter search filters and pagination (author, tags, minViews, recentDays, offset).
- [x] Task 57: Per-rule history across snapshots (`fb_get_rule_history`); live-tested.

### Task 45: Save user module

- [ ] Discover the backend create-preset endpoint and required metadata (`is_preset`, tags, description).
- [ ] Add `fb_save_preset` with explicit confirmation and cleanup on failure.
- [ ] Live-test with a temporary module; remove it afterwards.

### Task 46: Cloud metadata

- [ ] Add `fb_my_filters_set_metadata({saveStateName, description, tags, icon, autoUpdate, expectedIterationCount, confirm})`.
- [ ] Preserve `saveStateContent` exactly and verify the iteration count.
- [ ] Live-test on a temporary cloud entry.

### Task 47: Lint v3 and auto-fix

- [ ] Add `MISSING_CUSTOM_SOUND`, `INVALID_STYLE_COMBO`, and `EMPTY_BASE_TYPE_LIST`.
- [ ] Add `fb_fix_lint` for duplicate conditions/actions and empty lists with `dryRun`.
- [ ] Unit-test the fix planner; live-test a dry run.

### Task 48: Rule/condition search

- [ ] Add `fb_search_rules({baseType, class, rarity, ident, value, tier, section})`.
- [ ] Add `fb_find_base_type({baseType})` returning rules, tiers, sections, and visibility.
- [ ] Keep results bounded and read-only.

### Task 49: Compiled preview

- [ ] Add `fb_preview_filter({strictness, offset, limit})` returning compiled text with line ranges and hashes.
- [ ] Never mutate the live state.

### Task 50: Theme JSON

- [ ] Add `fb_export_theme({styleId, path})` and `fb_import_theme({path, expectedRevision, dryRun})`.
- [ ] Include style values and optional entry references; validate names and duplicates.

### Task 51: ZIP bundle

- [ ] Define a bundle manifest (strictness files, sounds, themes, hashes).
- [ ] Add export/import with path safety and a size cap.
- [ ] If cross-platform ZIP support is unreliable, record the blocker and keep a directory bundle.

### Task 52: Bulk section edits

- [ ] Extend `fb_bulk_edit_rules` to target catalog rules by section, not only custom rules.
- [ ] Keep the 500-target cap and `dryRun`.

### Task 53: Cloud prune

- [ ] Add `fb_my_filters_prune({namePrefix, olderThanDays, keep, dryRun})`.
- [ ] Write a local backup per deleted entry and preserve public entries unless forced.

### Task 54: Doctor

- [ ] Add `fb_doctor` reporting browser, login, bridge version, lock, open operations, snapshot count/size, and project paths.

### Task 55: Save-file patch

- [ ] Add `fb_apply_save_patch({path, entryIds, dryRun})` if a safe changes-only application path exists.
- [ ] Otherwise document the blocker.

### Task 56: Search filters and pagination

- [ ] Add `author`, `tags`, `minViews`, `recent`, and `offset` to preset/public list tools.

### Task 57: Rule history

- [x] Add `fb_get_rule_history({entryId, limit})` scanning snapshots and returning diffs.
- [x] Cap snapshot scans and report truncation.

## Sixth Gap Pass: workflow completion

- [x] Task 58: Active module list/reorder/hide (`fb_list_active_presets`, `fb_reorder_presets`, `fb_hide_preset`, `fb_unhide_preset`); live-tested.
- [x] Task 59: Preset metadata, publish/unpublish, and sharing link (`fb_update_preset_metadata`, `fb_publish_preset`, `fb_unpublish_preset`, `fb_preset_sharing`); live-tested.
- [x] Task 60: Rule template catalog (`fb_list_rule_templates`); live-tested.
- [x] Task 61: Bulk custom-rule remove/rename/clone (`fb_bulk_remove_custom_rules`, `fb_bulk_rename_custom_rules`, `fb_bulk_clone_custom_rules`); live dry-run tested.
- [x] Task 62: Strictness comparison and summary (`fb_strictness_summary`, `fb_compare_strictness`); live-tested.
- [x] Task 63: Coverage and uncovered base types (`fb_find_uncovered_base_types`, `fb_coverage_report`); live-tested.
- [x] Task 64: Contrast suggestions and catalog style auto-fix (`fb_suggest_contrast`; `fb_fix_lint` now handles `LOW_CONTRAST` and `INVALID_STYLE_COMBO`); live dry-run tested.
- [x] Task 65: Save-state icon and preset-tag catalogs (`fb_list_save_state_icons`, `fb_list_preset_tags`); live-tested.
- [x] Task 66: Export verification and save-file validation (`fb_verify_exports`, `fb_validate_save_file`); live-tested.
- [x] Task 67: Game list and game switch (`fb_list_games`, `fb_set_game`); live-tested no-op switch.
- [x] Task 68: Host-level ZIP bundle and backup scheduler scripts (`scripts/zip-bundle.ps1`, `scripts/install-backup-task.ps1`).
- [x] Task 69: Selective save-file patch — blocked (whole-state apply only).
- [x] Task 70: Final docs, tracker, and full test pass.

### Task 58: Active modules

- [ ] Add `fb_list_active_presets`, `fb_reorder_presets`, `fb_hide_preset`, and `fb_unhide_preset`.
- [ ] Use `changeGroupManager.getPresetIds`, `applyPresetOrder`, and `setHiddenPresetList`; snapshot and rollback.
- [ ] Live-test with a temporary module.

### Task 59: Preset metadata/sharing

- [ ] Add `fb_update_preset_metadata`, `fb_publish_preset`, and `fb_unpublish_preset` if the backend supports preset edits.
- [ ] Add `fb_preset_sharing` using `ProfileSaveStateElementUI.generateSharingLink`.
- [ ] Live-test on a temporary module; delete it afterwards.

### Task 60: Rule templates

- [ ] Probe `commandManager.entryBuilderDictionary` and expose builder names, targets, priority, and section.
- [ ] Add `fb_list_rule_templates`.

### Task 61: Bulk custom-rule lifecycle

- [ ] Add `fb_bulk_remove_custom_rules`, `fb_bulk_rename_custom_rules`, and `fb_bulk_clone_custom_rules`.
- [ ] Reuse `editCustomRule`, cap targets at 500, support dryRun, and snapshot/rollback.

### Task 62: Strictness comparison

- [ ] Add `fb_compare_strictness({left,right})` using compiled variants and rule counts.
- [ ] Add `fb_strictness_summary` with line/rule/byte counts per level.

### Task 63: Coverage

- [ ] Add `fb_find_uncovered_base_types` from `itemsBasetypeDictionary` vs rule BaseType data.
- [ ] Add `fb_coverage_report({baseTypes})` with rules, tiers, and visibility.

### Task 64: Contrast and style fixes

- [ ] Add `fb_suggest_contrast({entryId})`.
- [ ] Extend `fb_fix_lint` to apply `LOW_CONTRAST` and `INVALID_STYLE_COMBO` fixes to catalog rules via `fb_edit_rules`.

### Task 65: Catalogs

- [ ] Add `fb_list_save_state_icons` and `fb_list_preset_tags`.
- [ ] Keep them read-only and cache-free.

### Task 66: Verification

- [ ] Add `fb_verify_exports` comparing compiled text with exported files and hashes.
- [ ] Add `fb_validate_save_file({path})`.

### Task 67: Game type

- [ ] Probe `updateCoreDataValues` and game-type switching.
- [ ] Add `fb_list_games`; implement `fb_set_game` only if a safe reload path exists.

### Task 68: Host scripts

- [ ] Add a PowerShell ZIP bundle script.
- [ ] Add a Windows Task Scheduler backup installer using `scripts/backup-once.ts`.

### Task 69: Selective patch

- [x] Blocked: FilterBlade applies whole save states; no safe changes-only patch path.

### Task 70: Final verification

- [ ] Update README/SKILL/tracker, run build, unit, contract, and every live test.





