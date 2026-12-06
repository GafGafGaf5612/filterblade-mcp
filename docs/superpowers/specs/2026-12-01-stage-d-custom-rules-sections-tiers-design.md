# Stage D — Custom rules, conditions, sections, and tier structure

Date: 2026-12-01
Status: D1-D5 implemented (D4 section metadata is read-only by app design; D5 covers tier entries)
Base commit: `a0cccb7` (C2b tier-list writes)

## 1. Intent

Complete the local MCP server's editing parity with FilterBlade for the user-authored parts of
the filter: custom rules, their conditions, appearance, target section, order, sections
themselves, and the tier list structure. C2b already covers moving, adding, removing, and locking
tier-list items. Stage D covers the remaining structural editing.

The user asked for "all service functions", not a single scenario. The implementation therefore
must cover the full custom-rule and section editing surface that FilterBlade actually supports,
not only a convenient subset.

## 2. Evidence from the live app (2026-12-01)

Recon was read-only. The live page currently sits on the `My Filters` screen:

- `gFilterBlade.changeStorage.getCurrentlyLoadedSaveState()` is `null`.
- `gFilterBlade.customizeTree.isLoaded` is `false`.
- `gFilterBlade.filterData.filterEntries` has 1271 entries, but only 28 frozen custom-rule templates.
- The auto-save has 5668 changes: 1377 normal, 3986 conditional, 303 tier, 2 dynamic.
- The save references 310 conditional entry IDs, including `?CUniversalCustomRuleBSduIIh`.
- The save has 64 waypoints/sections (`gFilterBlade.filterData.waypoints.lookUp`) and 66 section
  `Comment` entries.

Conclusion: custom rules are materialized only after the saved filter is loaded into the filter
model (Customize screen / `loadSaveState`). Reading or writing custom rules while the page is on
`My Filters` is unsafe and would see templates, not the user's rules.

The app exposes these relevant APIs:

- `Filter.addConditionalEntry(index, filterEntry)` and
  `Filter.removeConditionalEntry(entryId)` for materialized conditional entries.
- `EntryBuilder.addAdditionalEntry(pattern, entryId)`, `removeEntry(entryId, pattern)`,
  `renameEntryId(entry, newId)`, `integrate(entryId)`, `updateCustomRuleTarget(entryId, waypointId)`,
  `getEntry`, `getAccessCluster`, `getAllEntries`, `getAllWaypoints`, `getTargetWaypoints`.
- `FilterEntry.set_Value(ident, value, index)`, `removeLine(ident, index)`, `getDynamicValue(ident)`,
  `getIdentList()`, `getLineAmount()`, `getEntryText()`, `getVisualEditor()`,
  `getPriorityIndex(builder)`, `setPriorityIndex(builder, priority)`.
- `ConditionalChange.createChangeValue(entryId, identifier, newValue)` and
  `changeStorage.addAndApplyChange("conditional", changeValue, filterEntry)`.
  `ConditionalChange.applyChangesToFilter` handles `Target`, `ConditionalEntryPriorityIndex`, and
  other idents through `AbstractChange.updateFilterEntry`.
- `VisualElement.createChange(ident, newValue, filterEntry, items)` returns a `conditional` change
  for conditional entries, a `progressionAppearance` change for builder-owned entries, and
  `normal`/`multi` changes for catalog entries. The B2 `VisualEditor.set_Value` path already uses
  this.
- `TierChange.createChangeValue(entryBuilderName, operation, entryId)` and
  `ElementAdder_Tier.addTier()` / `removeTier(index)` for tier structure.
- `TierListContainer.addEntryToTierList(groupId, entry)` / `removeFromTierList(groupId, entry)`.
- `FilterWaypointCollection.getByID(id)` / `register(waypoint)`, `FilterWaypoint`
  (`id`, `name`, `shortName`, `internalOrder`, `entry`), and `Filter.processWaypoint`.
- `CreateCommentSection(lines)` builds a `Comment` `FilterEntry`; `FilterEntry.isSectionEntry()`
  parses the `[xxxx]` section tags.

A real custom rule in the save: `?CUniversalCustomRuleBSduIIh`

- display name `79 A` via `CustomUserEntryDisplayName.newName`
- target `c4.gear.salvagable` via `Target.waypointId`
- priority `2998` via `ConditionalEntryPriorityIndex.newPrioIndex`
- conditions: two `AreaLevel` lines, two `ItemLevel` lines, `Rarity`, `Corrupted`, `BaseType`
- style changes: `SetBorderColor`, `SetBackgroundColor`, `SetFontSize`, `MinimapIcon`,
  `PlayEffect`, `ShowHide`

This sample proves that duplicate condition idents and explicit indexes are required.

## 3. Goals

- Read model for custom rules: stable `entryId`, display name, active/frozen state, priority,
  target waypoint/section, effective conditions, and effective appearance. Conditions must expose
  duplicate idents with a stable index.
- Read model for sections/waypoints: id, display name, short name, order, owning section entry.
- Read model for tier structure: existing tier entries with stable IDs, labels, order, and hidden
  state, in addition to the C1/C2 tier-list model.
- Edit existing custom rules: add/update/remove conditions, rename, set target waypoint, set
  priority, and edit appearance/visibility through the existing appearance schema.
- Lifecycle: create from a template or clone an existing custom rule, and remove a custom rule
  with all its conditional changes and tier-list membership cleaned up.
- Sections: rename, reorder, move a rule between sections, and create/delete sections if the
  service exposes a safe path.
- Tier structure: add/delete tiers inside an existing tier list; rename/reorder if the service
  exposes a safe path.
- Safety: every mutation requires `expectedRevision`, supports `dryRun`, writes a pre-snapshot,
  verifies a postcondition, rolls back atomically, journals the operation, and preserves the
  existing `state/current` checkpoint semantics.
- Tests: fake-app contract coverage for every branch, live dry-run/apply/restore acceptance, and
  updated README/skill/gap-report/tool counts.

## 4. Non-goals

- Creating or deleting whole tier-list groups (new `CustomSetManager` groups). Only tiers inside an
  existing tier list are in scope.
- Editing conditions on catalog rules. Catalog rules remain appearance-only; custom rules are the
  conditional entries.
- BTM writes; C2a already covers them.
- My Filters cloud create/update/delete; existing scope, not Stage D.
- Raw filter text/file editing outside the app's model.
- Auto-loading the saved filter inside the bridge. Stage D requires a loaded Customize state.
- Rewriting FilterBlade's save format or bypassing its `ConditionalChange`/`TierChange` classes.

## 5. Decisions

These are builder calls; they are included so the plan can proceed without re-litigating them.

- **Require a loaded filter.** New tools check
  `changeStorage.getCurrentlyLoadedSaveState() != null` and that the target entry exists in
  `filterData.filterEntries`. If not, return `CUSTOMIZER_NOT_LOADED` and tell the user to open
  Customize or load the filter. Do not auto-load, because loading is itself a mutation and can
  discard unsaved UI state.
- **Stable IDs only.** All custom-rule and section operations target `entryId`/waypoint `id`.
  Display names are aliases and may be duplicated.
- **Condition addressing.** Read conditions with `lineIndex` (the read/debug position in the
  entry's ident list), `identIndex` (the app's `identifier.index` occurrence among the same
  ident), and the raw ident. Writes target a condition by `identIndex`, which matches
  `FilterEntry.set_Value(ident, value, index)` and `removeLine(ident, index)`; the bridge resolves
  each op against the pre-state line list and applies removals in descending `identIndex` order,
  so a batch cannot shift a later target. A batch may contain at most one op per
  `(entryId, lineIndex)` (`CONDITION_BATCH_CONFLICT`). If a caller supplies only `ident` and the
  ident occurs once, the bridge resolves it; if it occurs more than once, `CONDITION_AMBIGUOUS`.
- **Conditions vs structure.** `Target`, `CustomUserEntryDisplayName`,
  `ConditionalEntryPriorityIndex`, `ShowHide`, `Set*`, `Play*`, `MinimapIcon`, and
  `DisableDropSound` are structural/appearance idents and are rejected by
  `setCondition`/`removeCondition`; they use `setTarget`, `setPriority`, `rename`, or
  `fb_edit_rules`. `Continue` is an action ident and is allowed as a condition value
  (`true`/`false`), but the read model lists it under `actions`, not `conditions`.
- **Editable predicate.** A custom rule is editable only when `conditional === true`,
  `frozen !== true`, `isSectionEntry() === false`, and its owner is a custom-rule `EntryBuilder`
  (not a tier builder, section, filler, or comment). Frozen option templates are read-only. An
  inactive rule (`isActive_ForUser() === false`) returns `CUSTOM_RULE_INACTIVE` unless
  `allowInactive: true`, mirroring B2. This prevents editing templates or rules the app will
  discard on reload.
- **Deterministic lifecycle IDs.** `add`/`clone` accept an optional `newEntryId`; if omitted, the
  bridge derives `${builder.name}D<base36(idHash|requestHash)>` and returns it in the dry-run result.
  FilterBlade's element-adder UI requires the ID to contain the builder name
  (`VisualEntryDropDownSelector.setEntry`); an explicit ID without it returns
  `CUSTOM_RULE_ID_INVALID`. Apply with the same ops/idempotency key uses the same ID. A conflicting
  ID returns `CUSTOM_RULE_EXISTS`; display names may duplicate. `add` always writes a `Target`
  conditional change for the effective/default target and calls `elementAdder.checkForNewTiers`
  after enable so `currentEntries` and `childElements` stay aligned. `clone` copies conditions,
  style, target, and priority, requires a new `name` (or appends " copy"), and resets GUI order/meta.
  `add` uses a `templateBuilderName` or `templateEntryId` from the live builder dictionary; a blank
  rule is not supported unless the app exposes a blank pattern.
- **Lifecycle dry runs.** `add`/`clone`/`remove` dry runs validate template/ID/name/target/priority,
  duplicate-ID, and element-adder preconditions without mutating the loaded filter; they return the
  would-be ID/change and the unchanged revision. Actual failure paths still restore the pre-edit
  snapshot. D2 edit dry runs keep the apply-and-restore behavior.
- **Grouping and GUI order.** A custom rule belongs to the `EntryBuilder` selected by its
  template/ID prefix; `EntryBuilder.tierListGroup` and `TierListContainer` define its tier-list
  membership. `CustomRuleGuiOrders` is UI order, not filter precedence; it is excluded from the
  content postcondition unless the app persists it in save metadata, in which case only the target
  builder's key is allowed. No separate user-facing group is introduced.
- **Ordering ownership.** `fb_edit_custom_rule.setTarget`/`setPriority` own rule placement and
  precedence; there is no section-metadata mutation tool. `setPriority` takes an absolute integer
  (`>= 0` and within the app's safe range); duplicates are allowed, higher values apply first,
  and the app's insertion order breaks ties. Postcondition checks the target priority and that no
  other rule's priority changed.
- **Section canonical, read-only.** `FilterWaypoint` is canonical: `{id, name, shortName,
  internalOrder, entry}`. The section `Comment` entry is its persisted representation; 64 waypoints
  and 66 section comments mean two comments are orphan/read-only and are reported separately.
  `setTarget` requires a waypoint ID. Section rename/reorder/create/delete are not exposed because
  FilterBlade does not persist comment/section changes; its Structure screen explicitly says those
  changes are session/download-only. `fb_list_sections` reports `capabilities: ["read"]`.
- **Section delete.** Not supported for the same persistence reason; `SECTION_NOT_EMPTY` and
  `SECTION_EDIT_UNSUPPORTED` remain reserved if a future app version exposes a persisted path.
  Moving rules out of a section is done with `fb_edit_custom_rule.setTarget`.
- **Tier add/delete.** `addTier` creates a new custom tier entry/panel through
  `ElementAdder_Tier.addTier()`, not a fixed `t1`/`t2` option-file level; it returns the new
  app-generated entry ID and optional display name. Fixed tier entries can be renamed through
  `CustomUserEntryDisplayName` and that change persists, but fixed levels cannot be created or
  deleted. `removeTier` refuses a non-empty tier (`TIER_NOT_EMPTY`) with its items; the caller must
  move them with `fb_edit_tier_list` first. `moveEntriesTo` is deferred. The dedicated hidden tier
  returns `TIER_HIDDEN_NOT_DELETABLE`, and fixed tiers return `TIER_STRUCTURE_UNSUPPORTED`.
  Reordering tier entries is UI-only and is not exposed.
- **Use the app's change classes.** Build writes through
  `ConditionalChange.createChangeValue` / `VisualElement.createChange` / `TierChange.createChangeValue`
  and `changeStorage.addAndApplyChange`; do not hand-craft save JSON.
- **Appearance reuse.** Extend `fb_edit_rules` to allow conditional custom-rule entries (not tier,
  section, filler, or comment entries) and reuse the existing style schema, style-combo rules, and
  `VisualEditor` path. Structural and condition edits live in a new custom-rule tool.
- **Proposed tools** (final names confirmed in the plan):
  - `fb_list_custom_rules`, `fb_get_custom_rule`
  - `fb_edit_custom_rule` (conditions, rename, target, priority, lifecycle add/clone/remove)
  - `fb_list_sections`
  - `fb_edit_section` — not added; section metadata is read-only because the app does not persist
    comment/section changes. Use `fb_edit_custom_rule.setTarget`/`setPriority` for rule placement.
  - `fb_edit_tier_structure` (add/delete/rename/reorder tiers if supported)
  - `fb_status` gains `customizerLoaded`, `saveLoaded`, `customRuleCount`, `sectionCount`.
- **Tool count** rises from 31 to 36; update README, skill, and stdio tests in the same slice that
  adds the tools. Bump the bridge version for every bridge-source change.

## 6. Sub-slices

Each slice is a separate commit with build/unit/contract/live verification and a fresh review.

### D1 — Read model and capability gate

- Add `fb_status` loaded-state fields and the `CUSTOMIZER_NOT_LOADED` precondition helper.
- Add `fb_list_custom_rules`, `fb_get_custom_rule`, and `fb_list_sections`.
- Custom-rule read model: entryId, name, active/frozen, priority, target waypoint/section,
  conditions (ident, operator, values/numericValue, count, isWildcard, lineIndex, identIndex),
  effective style, tier-list membership.
- Section read model: waypoint id, name, shortName, internal order, entryId, section tags.
- Extend the fake app with a materialized custom rule, duplicate-ident conditions, waypoints, and
  section comments. No mutations.
- Tests: read model, loaded/unloaded states, revision binding, pagination if needed.

### D2 — Existing custom-rule edits

- Add `fb_edit_custom_rule` ops: `setCondition`, `removeCondition`, `rename`, `setTarget`,
  `setPriority`.
- Extend `fb_edit_rules` to conditional entries for appearance/visibility.
- Use `ConditionalChange` and the existing `VisualEditor` path; postcondition checks the target
  entry's effective values, target/priority, and no other entry's conditional keys.
- Validation: condition ident/operator/values, duplicate-ident index, waypoint existence,
  priority bounds, name length/empty, style-combo conflicts.
- Tests: dry run, apply/restore, duplicate-ident edits, target change, priority change, rename,
  appearance, stale revision, ambiguous/missing conditions, postcondition and rollback.

### D3 — Custom-rule lifecycle

- Add `fb_edit_custom_rule` ops `add`, `clone`, `remove`.
- `add` requires a `templateBuilderName` or `templateEntryId`; optional overrides for name, target,
  priority, conditions, and style. `clone` copies conditions/style/target/priority, requires a new
  name, and resets GUI order. Both accept an optional `newEntryId`; otherwise the bridge derives
  `${builder.name}D<base36(idHash|requestHash)>` and returns it in the dry-run result. An explicit
  ID that does not contain the builder name returns `CUSTOM_RULE_ID_INVALID`. Duplicate IDs return
  `CUSTOM_RULE_EXISTS`; duplicate display names are allowed. Lifecycle dry runs validate
  preconditions without mutating the loaded filter.
- `remove` uses the builder's `ElementAdder_Tier.removeTier(index)` (`EntryBuilder.removeEntry`
  plus the tier-change cleanup); `TierChange.removeConditionalChangesByEntryID` receives a full
  `TierChange` value (not a bare `{entryId}`) and removes every associated conditional key. If no
  builder/element adder exists, return `CUSTOM_RULE_NOT_EDITABLE`.
- Postcondition: the entry exists/does not exist, all conditions/target/priority/style match,
  tier-list membership is consistent, and changed keys are limited to the expected entry.
- Tests: add from template, clone, remove, deterministic dry-run ID, idempotency, duplicate entry
  IDs, orphan-change check, dry run/rollback, and loaded live add → read → clone → remove → reload.

### D4 — Sections and ordering (verified: read-only section metadata)

- **Verified 2026-12-05:** FilterBlade's own Structure screen states that its changes are not saved
  by the save/load system, and the loaded 4100-change save contains only `normal`, `tier`,
  `conditional`, and `dynamic` change types — there is no comment/section change class. Section
  rename, section reorder, create, and delete therefore cannot satisfy the persisted-content and
  restore gates. No `fb_edit_section` tool is added; `fb_list_sections` exposes
  `capabilities: ["read"]` for sections and orphan comments, and orphan section comments stay
  read-only.
- Rule placement stays in `fb_edit_custom_rule`: `setTarget` moves a custom rule between existing
  sections through `Target.waypointId`, and `setPriority` reorders it through
  `ConditionalEntryPriorityIndex`. These paths are persisted and covered by contract and loaded
  live tests. `SECTION_EDIT_UNSUPPORTED` remains a reserved error if a future app version exposes
  a persisted section-metadata path.
- Tests: section capabilities read model; cross-section rule move; rule priority reorder; orphan
  comments; missing waypoint; rollback. Session-only Structure-screen edits are explicitly out of
  scope and must not be exposed as saved mutations.

### D5 — Tier-entry lifecycle (implemented and live-verified)

- `fb_edit_tier_structure` exposes one op per call: `addTier`, `renameTier`, and `removeTier`.
  `reorderTier` is not exposed because GUI order is not persisted order. `moveEntriesTo` is
  deferred; non-empty removal requires a preceding `fb_edit_tier_list` move.
- `addTier` resolves the non-hidden tier-list `EntryBuilder.elementAdder`, calls
  `ElementAdder_Tier.addTier()`, optionally applies `CustomUserEntryDisplayName`, and uses
  `TierChange.createChangeValue` through the app's change storage. It creates a custom tier/panel,
  not a fixed option-file tier level. Only builders with `skipInitialEntry === true` are accepted,
  so custom-rule groups cannot be used to create a tier entry.
- `renameTier` resolves the tier panel by stable entry ID and writes only
  `CustomUserEntryDisplayName`. It works on fixed and custom tier entries and does not move items,
  change tier tags, or change locks. Fixed entries are recognized by non-empty tier tags; custom
  tier entries by their tier-builder owner. Custom-rule panels are rejected. Postconditions compare
  the raw metadata name, so names containing `&`, `<`, or `>` are supported even though the app's
  display name is HTML-escaped, and unrelated conditional/non-conditional changes are rejected.
- `removeTier` resolves the entry through the non-hidden element adder. Fixed tiers return
  `TIER_STRUCTURE_UNSUPPORTED`; the dedicated hidden panel returns
  `TIER_HIDDEN_NOT_DELETABLE`; a non-empty panel returns `TIER_NOT_EMPTY` with its items. Empty
  removal calls `removeTier(index)` plus `TierChange.removeConditionalChangesByEntryID`.
- Postcondition: the entry/panel exists or is gone, exactly one tier add change was made, the
  panel set changed by exactly the expected entry, no orphan tier/conditional changes remain, and
  all unrelated placements/locks and builder/adder collections are unchanged. Dry runs are
  non-mutating; `NAME_INVALID` and batch/unsupported errors are pre-apply and leave no open
  operation. Some immediate UI lists can stay stale until reload; save content is authoritative.
- Tests: dry-run add/rename/remove; add with and without a name; fixed/custom rename; reload
  persistence; fixed/hidden/non-empty rejection; successful removal after moving the item;
  unknown list, hidden builder, batch, stale revision, unloaded Customize; live add → rename →
  remove with content fixpoint.

## 7. Architecture and safety invariants

- New bridge functions live in `src/filterblade/bridgeSource.ts`, wrapped by new
  `TieringEditor`/session methods and MCP tools. Reuse the `editTiering` journal pattern or add a
  parallel `editStructured` path with `acquireMutation`, `requireWritable`, `assertPageIdle`,
  `operations.begin`, pre-snapshot, `markApplying`, checkpoint, and complete.
- Every mutation returns `{revision, changes, snapshot, dryRun, operationId}`.
- Before applying: clone the auto-save, compute the expected revision, validate every op, and
  resolve every target before any write.
- After applying: compute the postcondition from effective entry values (not only change entries),
  compare the full save content, and verify the allowed changed keys. No-op uses a full-content
  fingerprint; an unexplained content delta is `POSTCONDITION_FAILED`, not `NO_CHANGES`.
- Rollback uses the existing `restoreState(before)` (`handleCustomFile` + content fixpoint) and
  reports `ROLLBACK_FAILED` if content is not restored.
- `state/current.filterBladeSaveFile` is written only after the postcondition and checkpoint.
- All writes are serialized in-process with `acquireMutation`; the page busy flag remains set for
  the bridge call.
- Errors are named and classified as not-applied vs unknown: `CUSTOMIZER_NOT_LOADED`,
  `CUSTOM_RULE_NOT_FOUND`, `CUSTOM_RULE_NOT_EDITABLE`, `CUSTOM_RULE_INACTIVE`,
  `CONDITION_NOT_FOUND`, `CONDITION_AMBIGUOUS`,
  `CONDITION_BATCH_CONFLICT`, `CONDITION_VALUE_INVALID`, `TARGET_WAYPOINT_NOT_FOUND`,
  `PRIORITY_INVALID`, `CUSTOM_RULE_EXISTS`, `CUSTOM_RULE_NAME_INVALID`, `SECTION_NOT_FOUND`,
  `SECTION_NOT_EMPTY`, `SECTION_EDIT_UNSUPPORTED`, `TIER_NOT_EMPTY`,
  `TIER_HIDDEN_NOT_DELETABLE`, `TIER_STRUCTURE_UNSUPPORTED`, `STRUCTURE_BATCH_UNSUPPORTED`,
  `NO_CHANGES`, plus the existing
  `STATE_CHANGED`/`POSTCONDITION_FAILED`/`EDIT_FAILED`/`ROLLBACK_FAILED`.
- Do not write `state/current` or a post-snapshot when the bridge returns a pre-apply error.

## 8. Testing and acceptance

- Fake app additions:
  - a materialized custom rule with duplicate condition idents, target, priority, name, style;
  - `Filter.addConditionalEntry`/`removeConditionalEntry`, `EntryBuilder` patterns and
    add/integrate/remove/rename, fake `ConditionalChange`/`TierChange` application;
  - `changeStorage.addAndApplyChange`/`addOrRemoveChange` and loaded-state flags;
  - waypoints, section comments, `CreateCommentSection`/`isSectionEntry`;
  - tier-list builder/element adder with add/remove tier and `TierListContainer`;
  - throw/postcondition hooks.
- Contract tests: every op, dry run, apply/restore, stale revision, duplicate/missing/ambiguous
  targets, unsupported paths, no-op with a non-change-group content mutation, postcondition
  rollback, exception rollback, and no open operations.
- Unit tests: tool registration/forwarding and the updated tool count.
- Live acceptance on `the golden filter`, after the user loads the filter in Customize:
  - dry-run then apply a rename/condition/target/priority change on a disposable custom rule,
    verify the effective values, then restore the exact content fixpoint;
  - create/clone/remove a test custom rule and restore;
  - rename/move/reorder a section and, if supported, create/delete a test section;
  - add, rename, and remove an empty tier entry and restore; verify fixed/hidden and non-empty
    guards in the contract suite;
  - no open operations and the pre-existing content fixpoint is restored.
- Docs: README implemented/not-implemented scope, skill workflow and errors, gap report Stage D
  status, plan file, bridge version note.

## 9. Acceptance criteria

- With a loaded filter, `fb_list_custom_rules` lists real custom rules, including duplicate
  conditions with stable indexes, target, priority, and effective style.
- `fb_get_custom_rule` returns enough information to edit every condition without guessing.
- `fb_edit_custom_rule` can rename, set/remove conditions, change target, and change priority with
  dry run, postcondition, rollback, and journaling.
- `fb_edit_rules` can edit custom-rule appearance without weakening catalog-rule safety.
- Custom-rule add/clone/remove leaves no orphan conditional or tier changes.
- Sections can be listed and, at minimum, renamed/moved/reordered; create/delete works if the app
  supports it and is explicitly unsupported otherwise.
- Tier entries can be added, renamed, and removed when empty, with lock/membership preservation;
  fixed tier levels, tier reorder, and non-empty removal in one call are explicitly unsupported.
- Build, unit, contract, and live tests pass; docs and tool counts are consistent; the working tree
  is clean and each slice is reviewed before commit.

## 10. Verification gates

- D2/D3: prove the `EntryBuilder`/`ElementAdder_Tier` path persists add/remove and that
  `TierChange.removeConditionalChangesByEntryID` (or `ChangeGroup.deleteRelatedChanges`) removes
  every conditional key for the entry.
- D4 completed: no section rename/order/delete path changes `saveStateContent`; FilterBlade marks
  Structure-screen changes as not saved by save/load. Ship `fb_list_sections` with
  `capabilities: ["read"]` plus rule target/priority only; reserve `SECTION_EDIT_UNSUPPORTED` for
  a future persisted path.
- D5: prove tier add/remove/rename/order changes persisted content; non-empty delete must use the
  explicit move disposition.
- The final condition value schema comes from the app's `AbstractChange`/`FilterLine` sanitizers;
  document it in the tool description.
- Tool count/names may be split in the plan; the safety path is unchanged.

## 11. Recon appendix

- `gFilterBlade.filterData` is a `Filter` instance; `filterEntries` is the entry array.
- `Filter.addConditionalEntry(index, entry)` inserts by priority; `removeConditionalEntry(entryId)`
  splices it out.
- `EntryBuilder.addAdditionalEntry(pattern, entryId)` clones a pattern and registers it;
  `EntryBuilder.integrate(entryId)` adds it to `filterData` and the tier-list container.
- `ConditionalChange.createChangeValue(entryId, identifier, newValue)` produces the save change
  shape `{version:3, entryId, identifier, newValue}`.
- `TierChange.createChangeValue(builderName, operation, entryId)` produces
  `{entryBuilderName, operation, entryId, version:4}`.
- `FilterWaypointCollection.register` assigns `internalOrder`; `FilterWaypoint` carries the
  section `id`, `name`, `shortName`, and `entry` id.
- `FilterEntry.isSectionEntry()` requires `dataType === "Comment"`, more than two lines, and a
  `[xxxx]` tag in `lineList[1]`; sections are comments, not conditional entries.
- The live page state on 2026-12-01 was `My Filters`, `getCurrentlyLoadedSaveState() = null`,
  `customizeTree.isLoaded = false`, 1271 filter entries, 28 frozen custom templates, 5668 save
  changes. This is why the precondition is non-negotiable.

