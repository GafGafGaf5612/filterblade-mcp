# `the golden filter` gap report

Date: 2026-11-30
Scope: Stage A + B2 + C1 + C2 + D MCP against a real 1.6 MB user filter. The B1 read model, S0 journal/async work, B2 catalog appearance writes, C1 tier-list/BTM reads, C2a/C2b tiering writes, and D1-D5 custom-rule, section-read, and tier-entry lifecycle work are implemented.

## 1. Filter shape

Loaded from My Filters as `TEST_FILTER_SAVE_STATE` (`the golden filter`, iteration 0).

| Measure | Value |
|---|---:|
| `saveStateContent` | 1,602,183 bytes |
| Changes | 5,668 |
| Change groups | 1 (`UserChanges`) |
| `filterData.filterEntries` | 1,575 |
| `OptionBasedItems` (Stage A catalog) | 501 |
| Non-empty compiled entries | 867 |
| Custom / tier entries | 331 |
| Fillers | 615 |
| Comments | 54 |
| Section entries | 64 |
| Export | 7 files, 365-367 KB each, ~51 s |
| Load from cloud | ~47 s |
| Dry-run edit | ~40 s |

Change types: `normal` 1,377; `conditional` 3,986; `tier` 303; `dynamic` 2.

Stage A exposes 501 of 867 content entries, or 58% of the filter's real rules. The missing
part is not cosmetic: it contains sounds, effects, minimap icons, tier entries, and custom
rules.

## 2. Stage A defects exposed by this filter (fixed in the working tree)

1. `fb_my_filters_list` timed out with `Runtime.callFunctionOn`. The cloud callback returns
   `{value: [...], tierData, refreshed_token, refreshTokenError}`; the bridge treated the
   envelope as an array and threw before resolving its promise. The bridge now unwraps
   `value`, ignores null slots, and returns the 15 real entries.
2. `hasDelta` was always false for user changes. `entry.isValueChanged()` only reports
   differences against the option-file initial value, not against `changeGroups`. The bridge
   now derives delta keys from the auto-save and reports 306 catalog rules with deltas
   (previously 0). `atRiskRules` grew from 8 to 131.
3. `atRiskRules` only scanned the first 100 rules. It now pages all catalog rules.
4. A dry run returned the pre-edit revision. Restoring a save state refreshes FilterBlade's
   outer metadata (`date_modified` and user fields), so the actual restored revision differs.
   The bridge now hashes the restored auto-save and returns that revision.
5. `getRule().conditions` mixed appearance identifiers (`SetTextColor`, `PlayAlertSound`, ...)
   into conditions. They are now filtered out.
6. Diff `from` was `null` for inherited colors. The bridge now captures effective pre-edit
   values before applying a batch, so a color change reports `from: "rgb(255, 0, 0)"`.
7. Loading the large save state exceeded the old 15 s / 20 s wait loops. Both now allow
   120 s; loading took 47 s.
8. Self-test was tied to the currently loaded filter version. It compared the fixture's
   `metaData.filterVersion` (`0.10.4a.2026.333.13`) with `getCurrentFilterVersion()` of the
   loaded filter (`0.10.4a` for `the golden filter`) and refused to record the fingerprint. The
   self-test now always compares the golden export hashes, allows the fixture base-version
   mismatch, and leaves the user's filter restored. The fingerprint covers the FilterBlade
   app build and appearance-ident table, not the loaded filter.

## 3. Stage A coverage gaps

### 3.1 Appearance (closed by B2)

Stage A could edit only `SetTextColor`, `SetBorderColor`, `SetBackgroundColor`, `SetFontSize`, and `ShowHide`. B2 adds sound, effect, minimap, `DisableDropSound`, and style-combo set/detach, with `null` clears.

| Effective appearance | Catalog entries | Custom/tier entries |
|---|---:|---:|
| `PlayAlertSound` | 109 | 135 |
| `PlayEffect` | 201 | 194 |
| `MinimapIcon` | 187 | 177 |
| `DisableDropSound` | 9 | 11 |

The save state contains 432 sound changes, 311 effect changes, 359 minimap changes, and 2
`DisableDropSound` changes. B2 exposes and edits them for catalog rules.

### 3.2 Stable identity (closed for catalog rules by B2)

Stage A used the option-file display name as the rule id. The custom part has 284 conditional
rules, 49 duplicated names, and 72 entries literally named `Unnamed Custom Rule`. Name-based
lookup cannot address them. B2 accepts a stable catalog `entryId` by scanning the option map,
rejects a mismatched `id`/`entryId` pair, and returns `RULE_NOT_EDITABLE` for non-catalog
entries. Custom, tier, section, filler, and comment writes remain Stage D work.

### 3.3 Style combos (closed by B2)

- 92 style definitions exist.
- 256 entries are subscribed to a style combo.
- 225 save-state changes clear `UsedEntryStyleCombi`; most customized rules are detached.

B2 exposes `styleCombo` in the read model, validates combo ids, sets or detaches them, and
refuses individual appearance edits on a subscribed rule with `STYLE_COMBO_ACTIVE` unless the
same edit includes `styleCombo: null`.

### 3.4 Clearing overrides (closed by B2)

Colors can be `false`/`null` ("inherit"), not only an RGB string. Counts in this filter:
47 `SetTextColor`, 60 `SetBorderColor`, 25 `SetBackgroundColor` false values. B2 accepts
`null` for colors, font size, sound, effect, minimap, `DisableDropSound`, and `styleCombo`.

### 3.5 Custom rules

284 conditional custom rules, with 219 `Show` and 65 `Hide`. Conditions in actual use:

| Condition | Entries |
|---|---:|
| `Class` | 229 |
| `Rarity` | 270 |
| `HasExplicitMod` | 232 |
| `Corrupted` | 212 |
| `Identified` | 233 |
| `BaseType` | 164 |
| `ItemLevel` | 107 |
| `AreaLevel` | 16 |
| `Mirrored` | 1 |
| `Continue` | 1 |

Operators include `==`, `>=`, `<=`, `=`, and counted mods such as `HasExplicitMod >= 2`.
Stage A exposes none of these rules, their priority (`2998`, `6000`, ...), their section
`Target` (`c4.gear.salvagable`, ...), or their rename metadata.

### 3.6 Tier lists and base-tier mapping

- 82 tier lists, 1,244 referenced filter entries.
- 303 tier changes; 12 `CustomRuleGuiOrders` groups (for example
  `?CUniversalCustomRuleD` with 208 entries, `?CUniversalCustomRuleB` with 45).
- 47 generated `?*NewTier*` entries.
- 2 dynamic base-tier-mapping changes:
  - `MasterBtmJewellery`: 14 base types;
  - `MasterBtmGear`: 301 base types.

The `MasterBtmGear` change assigns custom tiers 0/1/2/4 to 301 base types. C1 exposes the
tier lists and both BTM layers read-only; C2a adds BTM writes, and C2b owns tier-list writes.

### 3.7 Cloud load is not a byte-identical fixpoint

Loading `the golden filter` reports two warnings:

- `base version mismatch: cloud 0.10.4, site 0.10.4a.2026.333.13`;
- `load fixpoint mismatch: cloud sha256:4418...267a2, page sha256:c306...bcc5`.

The loaded page has the expected `Strict` strictness and 5,668 changes, so the content is
usable. The mismatch means FilterBlade normalizes the cloud save (metadata/default fields or
ordering) while loading it. Stage A warns and proceeds; Stage B should define which fields are
allowed to differ and compare semantic content instead of exact bytes.

### 3.8 Sections and order

64 section entries carry waypoint comments such as
`# !! Waypoint c4.gear.salvagable`. Custom rules are positioned into these sections through
`Target` changes and `ConditionalEntryPriorityIndex` changes (281 of them). Stage A treats
only flat catalog rules and cannot list sections, move a rule, or change priority.

## 4. Stage B: appearance and stable ids

### B1 implemented: read-only full catalog

- `fb_list_entries` reads all entry kinds by stable `entryId`, with `kind`, `conditional`,
  `active`, `priority`, `section`, `styleCombo`, `hasDelta`, `capabilities`, effective style,
  sound, effect, minimap, and `DisableDropSound`. On this filter it returns 1,575 entries:
  511 catalog, 284 custom, 47 tier, 64 section, 615 filler, 54 comment.
- `fb_get_entry` returns structured conditions and raw text for any entry.
- `fb_resolve_entry` returns every name match and marks duplicates as ambiguous.
- The Node catalog caches summaries per revision; cursors are revision-bound and return
  `CURSOR_STALE` after a manual edit.
- B2 adds writes for catalog rules by `id` or stable `entryId`; non-catalog entries stay read-only.

### S0a implemented: operation journal and idempotency

- `fb_edit_rules` writes a persistent record under `state/operations/` with
  prepared/applying/applied/committed/rolled_back/failed/unknown phases. `applied` is an
  open checkpoint with `postRevision` and a cached result.
- Retrying with the same `idempotencyKey` and payload returns the first result; reusing a key
  with different edits fails with `IDEMPOTENCY_KEY_REUSED`. Failed and rolled-back keys may
  safely retry with the same payload.
- An unfinished operation blocks new edits with `RECOVERY_REQUIRED`; `fb_status` exposes
  `pendingOperation` (including `preRevision`, `preSnapshotId`, `postRevision`) and
  `recoveryRequired`. `fb_list_operations` reads the journal without the browser.
- `fb_recover_operation` resolves an unknown record after explicit `confirm: "RECOVER"` and
  records the observed revision for a committed recovery.
- S0b1: while an operation is open, every mutation is blocked, including load, revert,
  strictness, export, and My Filters.
- S0b2: load, revert, strictness, export, and My Filters save/load/delete now write the same
  journal records and accept an `idempotencyKey`. The journal marks `applying` only when the
  mutating bridge call is about to be sent; errors before that point are `failed`, errors after
  it stay `unknown` until a checkpoint or explicit recovery. The bridge reports `busy` for these
  calls, so a timed-out call cannot be reconciled while the page is still working.
- My Filters save/delete are marked `revisionObservable: false`, because they change cloud state
  without changing the page revision; an interrupted call stays `unknown` until the cloud list is
  checked. An already-`unknown` record is never auto-resolved by a later revision.
- `fb_self_test` is a maintenance path that restores its own pre-test state and is not journaled
  as a single operation; run it alone.
- S0b3: `fb_load_state`, `fb_revert`, `fb_export_all`, and `fb_my_filters_load` accept
  `async: true`. The tool returns `{operationId, tool, reused}` as soon as the journal record
  exists; `fb_get_operation` and `fb_wait_operation` read progress without the browser. A repeated
  start with the same key and payload returns the same operation, including a committed one.
- While an async operation is owned by this server, it holds the mutation lock: `fb_self_test`,
  `fb_save_state`, `fb_open`, and every other mutation refuse with `OPERATION_IN_PROGRESS`.
  `fb_status.pendingOperation.inProgress` and `operation.running` distinguish a live task from a
  stale record. `fb_recover_operation` refuses a live op, and non-active open records fall through
  to the normal reconcile/recovery path. `fb_wait_operation` reads the journal outside the tool
  queue.
- Deferred to S0c: dry-run on an isolated clone.

### B2 implemented: catalog appearance writes

- `fb_edit_rules` targets a catalog rule by `id` or stable `entryId` (string or number);
  sending both requires them to resolve to the same entry (`RULE_MISMATCH`). Non-catalog
  entries return `RULE_NOT_EDITABLE`. Batches reject a repeated target with
  `DUPLICATE_TARGET` so a later edit cannot bypass the style-combo guard.
- Writable appearance: text/border/background color, font size, sound, effect, minimap,
  `DisableDropSound`, and `styleCombo`. All accept `null` to clear; sound accepts
  `PlayAlertSoundPositional` as well as the other three idents. Built-in sound ids, community
  sounds, effect colors, and minimap sizes/colors/shapes are validated against the live
  option tables (`APPEARANCE_VALUE_INVALID` / `APPEARANCE_OPTIONS_UNAVAILABLE`); custom alert
  sounds accept the configured name and reject control characters.
- Style combos: a non-null combo cannot be combined with individual appearance fields
  (`STYLE_COMBO_CONFLICT`), unknown ids return `STYLE_COMBO_NOT_FOUND`, and individual edits
  on a subscribed rule return `STYLE_COMBO_ACTIVE` unless the same edit includes
  `styleCombo: null` to detach.
- `fb_list_appearance_options` returns the revision-bound sound types/ids, community sounds,
  effect colors, minimap sizes/colors/shapes, and style-combo ids; it fails with
  `APPEARANCE_OPTIONS_UNAVAILABLE` rather than silently returning empty tables.
- `fb_list_entries` adds `styleCombo` and `hasStyleCombo` filters. `fb_get_entry` accepts a
  numeric or string `entryId`, matching the numeric id returned by `fb_list_rules`.
- `fb_diff` maps the new appearance idents to `sound`, `effect`, `minimap`,
  `disableDropSound`, and `styleCombo`.
- Live verification on `the golden filter`: sound (positional), effect, minimap, and
  `DisableDropSound` were applied, cleared with `null`, and read back; a style combo was set
  and cleared non-dry; `Uniques Tier 1` (`entryId` 355) was restored from a pre-edit snapshot
  to fixpoint `sha256:c3063374...bcc5` with no open operations.

### B2-D3 design notes

The remaining B2-D3 design notes below are kept for Stage C-D. B2-specific pieces are
implemented as described above.

### `fb_list_rules` additions

```ts
{
  kind?: "catalog" | "custom" | "tier" | "section" | "all";
  conditional?: boolean;
  section?: string;
  styleCombo?: string;
  hasSound?: boolean;
  hasEffect?: boolean;
  hasMinimap?: boolean;
  disableDropSound?: boolean;
}
```

`RuleSummary` additions:

```ts
{
  entryId: string | number;      // stable page id, primary key
  id: string;                    // display name, for compatibility only
  kind: "catalog" | "custom" | "tier" | "section";
  conditional: boolean;
  priority: number | null;
  section: string | null;        // waypoint / Target
  styleCombo: string | null;     // UsedEntryStyleCombi
  sound: {ident: string; id: string | number; volume: number} | null;
  effect: {color: string; temp: boolean} | null;
  minimap: {size: number; color: string; shape: string} | null;
  disableDropSound: boolean | null;
}
```

### `fb_get_rule`

- Accept `id` or `entryId`; if a name is ambiguous, return `AMBIGUOUS_RULE` with candidates.
- Return structured conditions with operators and values, plus `raw` lines.
- Return `editable: false` with a reason for sections, fillers, and comments.

### `fb_edit_rules` style additions

```ts
style?: {
  textColor?: string | null;        // null clears to inherit
  borderColor?: string | null;
  backgroundColor?: string | null;
  fontSize?: number | null;
  sound?: {ident: "PlayAlertSound" | "PlayAlertSoundPositional" |
                  "CustomAlertSound" | "CommunitySound";
           id: string | number; volume: number} | null;
  effect?: {color: string; temp?: boolean} | null;
  minimap?: {size: number; color: string; shape: string} | null;
  disableDropSound?: boolean | null;
  styleCombo?: string | null;       // null detaches
};
```

Page value formats to preserve:

- sound: `[ident, [soundNo, volume]]`, e.g. `["PlayAlertSound", ["6", "154"]]`;
- effect: `["Red"]` or `["White", "Temp"]`;
- minimap: `["2", "White", "Circle"]`;
- `DisableDropSound`: boolean / null;
- `UsedEntryStyleCombi`: style id string / null.

Add `RULE_NOT_EDITABLE` for section/filler/comment entries and `AMBIGUOUS_RULE` for duplicate
names.

## 5. Stage C: tier lists and BTM

### C1 implemented: read-only tier lists and BTM

- `fb_list_tier_lists` returns 82 lists on `the golden filter`, each with a stable `tierListId`,
  label, entry count, tier keys, groups, builder ids, and lock count.
- `fb_get_tier_list` accepts a string or numeric `tierListId` and returns each entry's tier,
  base types, visibility, style combo, and locked base types. `1000016` is the Uniques list;
  `Uniques Tier 1` is `entryId` 355 with display name `S - 1+ divine` and tier `t1`.
- Tier-list entries with empty tier keys are preserved as `tier: ""`; duplicate entries keep
  their index.
- `fb_list_btm` parses the option-file `BaseTypeMatrix` definitions and merges the current
  `btmMergedChange2026Q1` dynamic layers. It returns `MasterBtmGear` (4 tiers + catchall,
  301 changes) and `MasterBtmJewellery` (4 tiers, 14 changes).
- `fb_get_btm` returns `{baseType, tier, mode, locked}` changes, every tier including empty
  ones, locked base types, and `unknownBaseTypes` for names absent from the item data.
- All four reads are revision-bound and do not mutate filter content.

### C2a implemented: BTM writes

- `fb_edit_btm` takes `expectedRevision`, one `btmName`, and `ops` of `set`/`clear`.
  `set` supports tier and `mode: 0|2`; `clear` removes the local override back to the initial tier.
- Writes are limited to base types currently represented in the BTM tier entries. Layer-only
  names return `BASE_TYPE_NOT_APPLICABLE`; unknown names return `BASE_TYPE_NOT_FOUND`. The
  catchall tier is read-only, so a catchall target returns `TIER_OUT_OF_RANGE`; a target tier
  with no entry clusters returns `TIER_EMPTY` before any mutation.
- The session saves the pre-snapshot; the bridge pre-validates tiers/modes, applies the BTM data,
  verifies that only the requested assignments and the target dynamic layer changed, and restores
  on any failure. `dryRun` restores the content before returning.
- The live `MasterBtmGear` round-trip moved `Akoyan Spear` from tier 1 to tier 3 and back,
  restored content fixpoint `sha256:c3063374...bcc5`, and left no open operation.
- C2a itself does not add create/delete tier or rule-condition edits.

### C2b implemented: tier-list writes

`fb_edit_tier_list` takes `expectedRevision`, one `tierListId`, and `ops` of `move`, `add`,
`remove`, or `lock`. `move`/`add` target a panel by `targetTier`, `targetEntryId`, or both;
`targetEntryId` is required when a tier has multiple entries. `add` requires an item not already
in the list, and a repeated `remove` of an item already in the hidden tier returns
`BASE_TYPE_ALREADY_HIDDEN`. Moves preserve lock state; `remove` moves to the hidden tier when
present, otherwise deletes and unlocks. Create/delete tier remain deferred.
The live `1000016` Uniques round-trip moved `Ring` from tier 1 to tier 2 and back, preserved
its lock, restored content fixpoint `sha256:c3063374...bcc5`, and left no open operation.

### `fb_edit_tier_list`

```ts
{
  expectedRevision: string;
  tierListId: string | number;
  dryRun?: boolean;
  ops: Array<
    | {op: "move" | "add"; items: string[]; targetTier?: string; targetEntryId?: string | number}
    | {op: "remove"; items: string[]}
    | {op: "lock"; items: string[]; locked: boolean}
  >;
}
```

### `fb_edit_btm`

```ts
{
  expectedRevision: string;
  btmName: string;
  dryRun?: boolean;
  ops: Array<
    | {op: "set"; baseType: string; tier: number; mode?: 0 | 2}
    | {op: "clear"; baseType: string}
  >;
}
```

## 6. Stage D: custom rules, conditions, sections, order

### D1 implemented: loaded custom-rule and section reads

- `fb_list_custom_rules` lists loaded conditional custom rules with stable `entryId`, name,
  active/frozen state, priority, target waypoint/section, builder, tier-list group, style summary,
  and condition count. It excludes frozen option templates, generated tier entries, sections,
  fillers, and comments.
- `fb_get_custom_rule` returns the effective conditions with `lineIndex` and `identIndex`, so
  duplicate idents (for example two `ItemLevel` or `HasExplicitMod` lines) keep their own
  operators and values. `Continue` is returned under `actions`, not `conditions`, and
  `conditionCount` counts structural conditions only. It also returns target, priority, style,
  and raw text.
- `fb_list_sections` lists waypoint sections and separates section comments without a waypoint as
  `orphans`. `FilterWaypoint.entry` may be a live `FilterEntry` object, not just an ID; the bridge
  resolves both shapes. Orphans are found through `isSectionEntry()` tags, which includes
  `comment:` section entries.
- All three reads require `changeStorage.getCurrentlyLoadedSaveState()`; otherwise they return
  `CUSTOMIZER_NOT_LOADED`. `fb_status` exposes `saveLoaded`, `customizerLoaded`,
  `customRuleCount`, and `sectionCount`.
- At D1 the bridge was `v35` and the server registered 34 tools; D2 raised both to `v39`/35. The fake-app contract covers loaded and
  unloaded states, real waypoint entry objects, comment orphans, frozen/tier exclusion, duplicate
  conditions, and `Continue` actions. The live test covers the unloaded gate; the loaded branch is
  run after the user loads the filter in Customize. A read-only live shape probe found 64 waypoint
  entry objects (zero strings), 49 tagged waypoint sections, and 17 `comment:` orphans; no entry ID
  resolved to `[object Object]`.
- At D1 custom-rule writes, lifecycle, and section edits remained; D2-D3 now cover custom-rule edits and lifecycle, D4 covers read-only section metadata plus rule placement, and D5 covers the tier-entry lifecycle.

### D2 implemented: existing custom-rule edits

- `fb_edit_custom_rule` supports `rename`, `setTarget`, `setPriority`, `setCondition`, and
  `removeCondition` by stable `entryId`. Every call requires `expectedRevision`, supports `dryRun`,
  writes a pre-snapshot, journals the operation, verifies a postcondition, and restores on failure.
- Scalar conditions (`ItemLevel`, `AreaLevel`, `StackSize`, `Quality`, `GemLevel`, `WaystoneTier`,
  `Sockets`, `Corrupted`) and list conditions (`BaseType`, `Class`, `Rarity`, `HasExplicitMod`) are
  supported. Duplicate idents are addressed by `identIndex`; an optional `lineIndex` must match the
  read model. `Continue`, style idents, and metadata idents are rejected with
  `CONDITION_NOT_EDITABLE`. Malformed values/operators return `CONDITION_VALUE_INVALID` /
  `CONDITION_OPERATOR_INVALID`.
- `fb_edit_rules` now accepts editable custom conditional entries by `entryId` for appearance and
  visibility. Frozen templates, tier entries, sections, fillers, and comments remain
  `RULE_NOT_EDITABLE`.
- The bridge writes through `ConditionalChange` and `changeStorage.addAndApplyChange`; condition
  changes use the app's `normal`/`change` identifier modes and `operator`/`list-change` value
  shapes. Appearance uses the existing `VisualEditor` path.
- The bridge is `v40` and the server registers 35 tools. Contract coverage includes dry-run,
  apply/restore, duplicate indexes, list add/remove, invalid values/operators, postcondition
  rollback, and custom appearance. The live unloaded gate passes; the loaded priority/revert
  branch is run after the user loads the filter in Customize.
- Custom-rule lifecycle is D3; D4 verified that section metadata is read-only and covered rule placement; D5 now implements the tier-entry lifecycle.

### D3 implemented and live-verified: custom-rule lifecycle

- `fb_edit_custom_rule` exposes `add`, `clone`, and `remove`; contract tests cover template add,
  clone, remove, duplicate IDs, deterministic IDs, dry-run, and rollback.
- Deterministic IDs include the template builder name (`${builder.name}D<base36(idHash)>`), because
  FilterBlade's `VisualEntryDropDownSelector.setEntry` requires it. An explicit `newEntryId` without
  the builder name returns `CUSTOM_RULE_ID_INVALID`. The bridge applies a `Target` conditional change
  for the effective/default target, enables the entry, and calls `elementAdder.checkForNewTiers` so
  `currentEntries` and `childElements` stay aligned.
- Remove calls `elementAdder.removeTier(index)` and passes a full `TierChange` value to
  `TierChange.removeConditionalChangesByEntryID`; the postcondition also checks the element-adder
  slot. Lifecycle dry runs validate preconditions without mutating; actual failures restore the
  pre-edit snapshot.
- **D3 is production-ready.** A loaded `the golden filter` run passed
  add → read → clone → read → dry-run remove → remove clone → remove source, left the save content
  byte-identical to the pre-test content, and a full page reload plus cloud reload showed no test
  rules. The bridge is `v50` and the server registers 35 tools.
- Condition/style overrides on add/clone are deferred; use the D2 edit tools after creation.

### D4 implemented: read-only section metadata and live rule placement

- FilterBlade's Structure screen states that its changes are not saved by the save/load system, and
  the loaded `the golden filter` save contains only `normal`, `tier`, `conditional`, and `dynamic`
  change types. There is no comment/section change class, so section rename, section reorder,
  create, and delete cannot be persisted or restored. No `fb_edit_section` tool was added.
- `fb_list_sections` now returns `capabilities: ["read"]` for sections and orphan comments. Orphans
  stay read-only.
- Rule placement across existing sections is covered by `fb_edit_custom_rule.setTarget`
  (`Target.waypointId`) and `setPriority` (`ConditionalEntryPriorityIndex`). Metadata dry runs are
  non-mutating, so a target dry run leaves the revision unchanged.
- A loaded `the golden filter` run moved a custom rule to a different section, verified the new
  `targetWaypoint`/`targetSection`, and restored the original target through the pre-edit snapshot
  with no pending operation. The bridge was `v50` at D4 completion; D5 raises it to `v58`.

### D5 implemented: tier-entry lifecycle

- FilterBlade's "Add tier" control calls `ElementAdder_Tier.addTier()`, which creates a new tier
  entry and panel; it does not create a fixed `t1`/`t2` level. Fixed tier levels come from the
  option file and cannot be created or deleted through save/load.
- `fb_edit_tier_structure` takes one op per call. `addTier` resolves the non-hidden tier builder,
  calls `addTier()`, optionally applies `CustomUserEntryDisplayName`, and verifies exactly one tier
  add change and one new panel, no unrelated conditional/non-conditional changes, and the raw
  (unescaped) display name. `dryRun` returns `createdEntryId: null` without mutating.
- `addTier` only accepts a true tier builder (`skipInitialEntry === true`), so custom-rule groups
  such as `1000094` return `TIER_LIST_NOT_EDITABLE`. `renameTier`/`removeTier` only accept fixed
  tier entries (non-empty tier tags) or entries owned by a tier builder; custom-rule panels return
  `TIER_STRUCTURE_UNSUPPORTED`.
- `renameTier` works on fixed and custom tier entries through a `CustomUserEntryDisplayName`
  conditional change. It does not move items, change tier tags, or change locks. A direct live probe
  on fixed tier `355` verified the persisted change before the final API shape; the final contract
  suite covers fixed and custom renames, and the final live test renames a custom tier entry.
- `removeTier` resolves the entry through the non-hidden element adder, refuses fixed tiers
  (`TIER_STRUCTURE_UNSUPPORTED`), the dedicated hidden panel (`TIER_HIDDEN_NOT_DELETABLE`), and
  non-empty panels (`TIER_NOT_EMPTY` with the item list). The caller moves items with
  `fb_edit_tier_list` first; `moveEntriesTo` is deferred. Removal calls `removeTier(index)` plus
  `TierChange.removeConditionalChangesByEntryID`, and the postcondition checks the entry, panel
  count, tier changes, conditional/non-conditional changes, builder/adder cleanup, placements, and
  locks. The immediate `tierListData` UI list can stay stale until reload; the save content is the
  source of truth.
- A loaded `the golden filter` run on app `1.1.7051` dry-ran and added an empty custom tier, renamed it,
  dry-ran and removed it, verified the canonical save content matched the pre-test content, and left
  no pending operation. Contract coverage adds fixed/hidden rejection with a fixed entry present in
  the adder, non-empty rejection and recovery after moving the item, HTML-special names, stale
  revision, unloaded Customize, hidden builder, batch rejection, rollback/throw failures,
  snapshot revert, panel disappearance, placement/lock preservation, and reload change counts.
- The bridge is `v58`; the server registers 36 tools. No test tier entry remains in the live filter.


## 7. Cross-cutting requirements

1. **Stable ids first.** Every Stage B-D operation must key on `entryId`; names are aliases.
2. **Effective values, not change entries.** A rule can inherit a color from the base style
   and still have a `null` change entry. Read via `VisualEditor.value.getValue(index, false)`,
   not only `changeGroups`.
3. **Style combos can override edits.** Expose `UsedEntryStyleCombi` and require detaching
   with `styleCombo: null`, or return `STYLE_COMBO_ACTIVE` (implemented in B2).
4. **Performance.** The save state is 1.6 MB. Cache parsed change indexes per revision;
   `listRules` currently re-parses it on every page. Export ~51 s, load ~47 s, dry run ~40 s
   are within the 155 s server timeout but leave little headroom. Add a progress-friendly
   timeout or split long operations.
5. **At-risk noise.** 131 of 501 catalog rules are inactive-at-current-strictness but have
   deltas. Cap the status list or summarize by section; do not return 131 ids in every status.
6. **Privacy.** The live filter contains user-authored names and base types. Keep sessions,
   exports, and generated fixtures out of git and out of reports.
7. **Fake-app tests.** B2 extended the fake app with sound, effect, minimap,
   `DisableDropSound`, a style combo, and appearance constants. C1 added tier lists, BTM
   definitions/layers, locks, empty tiers, and unknown base types.

## 8. Suggested order

1. Stage B stable ids + full appearance read/write + clearing + style combo handling.
   - B1 read-only catalog: implemented.
   - S0a edit journal + idempotency: implemented.
   - S0b1-b3 recovery gate, journaled mutations, async operations: implemented.
   - B2 catalog appearance writes: implemented and verified live.
2. Stage C tier lists and BTM.
   - C1 read-only tier lists and BTM: implemented and verified live.
   - C2a BTM writes: implemented and verified live.
   - C2b tier-list writes: implemented and verified live.
3. Stage D custom rules, conditions, sections, and ordering.
   - D1 loaded custom-rule and section reads: implemented and contract-verified; live loaded
     branch pending a loaded Customize.
   - D2 existing custom-rule edits: implemented; loaded priority/revert passed.
   - D3 custom-rule lifecycle: implemented and live-verified.
   - D4 read-only section metadata and rule placement: implemented and live-verified.
   - D5 tier-entry lifecycle: implemented and live-verified; fixed tier-level create/delete, tier
     reorder, and non-empty removal disposition remain deferred.
4. A second live acceptance pass on `the golden filter`, using dry runs and restoring the cloud
   iteration 0 state after the test.

Do not merge Stage B-D into `fb_edit_rules` without `expectedRevision`, dry run, pre/post
snapshots, and postcondition rollback. The current atomic batch/rollback path is the main
reason the large filter is safe to edit.
