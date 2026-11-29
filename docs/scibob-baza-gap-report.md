# `scibob baza` gap report

Date: 2026-11-29
Scope: Stage A MCP against a real 1.6 MB user filter. Stage B1 read-model is implemented; write stages B2-D3 are not.

## 1. Filter shape

Loaded from My Filters as `OSNR1KPPVE6IAV` (`scibob baza`, iteration 0).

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
   loaded filter (`0.10.4a` for `scibob baza`) and refused to record the fingerprint. The
   self-test now always compares the golden export hashes, allows the fixture base-version
   mismatch, and leaves the user's filter restored. The fingerprint covers the FilterBlade
   app build and appearance-ident table, not the loaded filter.

## 3. Stage A coverage gaps

### 3.1 Appearance

Only `SetTextColor`, `SetBorderColor`, `SetBackgroundColor`, `SetFontSize`, and `ShowHide`
are editable.

| Effective appearance | Catalog entries | Custom/tier entries |
|---|---:|---:|
| `PlayAlertSound` | 109 | 135 |
| `PlayEffect` | 201 | 194 |
| `MinimapIcon` | 187 | 177 |
| `DisableDropSound` | 9 | 11 |

The save state contains 432 sound changes, 311 effect changes, 359 minimap changes, and 2
`DisableDropSound` changes. None are visible or editable through Stage A.

### 3.2 Stable identity

Stage A uses the option-file display name as the rule id. The custom part has 284 conditional
rules, 49 duplicated names, and 72 entries literally named `Unnamed Custom Rule`. Name-based
lookup cannot address them. `fb_get_rule("79 A")` and `fb_get_rule("?CUniversalCustomRuleBSduIIh")`
both return `RULE_NOT_FOUND`.

Any Stage B-D tool must accept the stable page `entryId` and treat a name as a convenience
only when it resolves to exactly one entry.

### 3.3 Style combos

- 92 style definitions exist.
- 256 entries are subscribed to a style combo.
- 225 save-state changes clear `UsedEntryStyleCombi`; most customized rules are detached.

Stage A never exposes `UsedEntryStyleCombi`. Editing colors on a subscribed rule may be
overwritten when the style is reapplied. Stage B needs `styleCombo` in rule details and an
explicit detach option.

### 3.4 Clearing overrides

Colors can be `false`/`null` ("inherit"), not only an RGB string. Counts in this filter:
47 `SetTextColor`, 60 `SetBorderColor`, 25 `SetBackgroundColor` false values. Stage A cannot
clear an override because its schema accepts only a color string.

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

The `MasterBtmGear` change assigns custom tiers 0/1/2/4 to 301 base types. Stage A cannot
see or change any of this.

### 3.7 Cloud load is not a byte-identical fixpoint

Loading `scibob baza` reports two warnings:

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
- Writes remain Stage A only (text/border/background color, font size, Show/Hide on catalog
  rules).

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

### B2-D3 proposed

Extend the existing rule tools rather than add parallel ones.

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
  sound?: {ident: "PlayAlertSound" | "CustomAlertSound" | "CommunitySound";
           id: string | number; volume: number} | null;
  effect?: {color: string; temp?: boolean} | null;
  minimap?: {size: number; color: string; shape: string} | null;
  disableDropSound?: boolean | null;
  styleCombo?: string | null;       // null detaches
};
soundVolume?: number;               // optional shorthand
```

Page value formats to preserve:

- sound: `[ident, [soundNo, volume]]`, e.g. `["PlayAlertSound", ["6", "154"]]`;
- effect: `["Red"]` or `["White", "Temp"]`;
- minimap: `["2", "White", "Circle"]`;
- `DisableDropSound`: boolean / null;
- `UsedEntryStyleCombi`: style id string / null.

Add `RULE_NOT_EDITABLE` for section/filler/comment entries and `AMBIGUOUS_RULE` for duplicate
names.

## 5. Proposed Stage C: tier lists and BTM

### `fb_list_tier_lists`

Return `tierListId`, label/group, entry count, tier count, and whether it is locked. The real
filter has 82 lists and 1,244 entries.

### `fb_get_tier_list`

Return tiers, entries, lock state, and the associated custom-rule group.

### `fb_tier_edit`

```ts
{
  expectedRevision: string;
  dryRun?: boolean;
  ops: Array<
    | {op: "add"; tierList: string; items: string[]; targetTier: string}
    | {op: "remove"; tierList: string; items: string[]}
    | {op: "move"; tierList: string; items: string[]; targetTier: string}
    | {op: "createTier"; tierList: string; name: string; after?: string}
    | {op: "deleteTier"; tierList: string; name: string}
    | {op: "lock"; tierList: string; items: string[]; locked: boolean}
  >;
}
```

### `fb_btm_edit`

```ts
{
  expectedRevision: string;
  dryRun?: boolean;
  ops: Array<
    | {op: "set"; btm: "MasterBtmGear" | "MasterBtmJewellery"; baseType: string;
       tier: 0 | 1 | 2 | 3 | 4; mode?: number}
    | {op: "clear"; btm: string; baseType: string}
  >;
}
```

This directly addresses the 315 base-type overrides hidden in the two dynamic changes.

## 6. Proposed Stage D: custom rules, conditions, sections, order

### `fb_list_custom_rules` / `fb_get_custom_rule`

List from `filterEntries` where `conditional === true`, including generated tier entries and
sections. 284 real custom rules in this filter.

### `fb_rule_edit`

```ts
{
  expectedRevision: string;
  dryRun?: boolean;
  ops: Array<
    | {op: "add"; name: string; conditions: Condition[]; style?: RuleStyleInput}
    | {op: "clone"; entryId: string; name: string}
    | {op: "remove"; entryId: string}
    | {op: "rename"; entryId: string; name: string}
    | {op: "setCondition"; entryId: string; ident: string; operator?: string;
       values: string[] | number[] | string}
    | {op: "removeCondition"; entryId: string; ident: string}
    | {op: "setPriority"; entryId: string; priority: number}
    | {op: "setTarget"; entryId: string; waypointId: string}
  >;
}
```

`Condition` shape:

```ts
{
  ident: "Class" | "Rarity" | "BaseType" | "HasExplicitMod" |
         "ItemLevel" | "AreaLevel" | "Corrupted" | "Identified" |
         "Mirrored" | "Continue" | string;
  operator?: "==" | ">=" | "<=" | "=" | ">" | "<";
  values: string[] | number[] | string;
  count?: number;   // HasExplicitMod >= N
}
```

### `fb_list_sections` / `fb_move_rule`

Return the 64 section entries and their waypoints; move a rule by `Target` and reorder by
`ConditionalEntryPriorityIndex`.

## 7. Cross-cutting requirements

1. **Stable ids first.** Every Stage B-D operation must key on `entryId`; names are aliases.
2. **Effective values, not change entries.** A rule can inherit a color from the base style
   and still have a `null` change entry. Read via `VisualEditor.value.getValue(index, false)`,
   not only `changeGroups`.
3. **Style combos can override edits.** Expose `UsedEntryStyleCombi`; either detach before
   editing or return `STYLE_COMBO_ACTIVE` unless `detachStyle: true`.
4. **Performance.** The save state is 1.6 MB. Cache parsed change indexes per revision;
   `listRules` currently re-parses it on every page. Export ~51 s, load ~47 s, dry run ~40 s
   are within the 155 s server timeout but leave little headroom. Add a progress-friendly
   timeout or split long operations.
5. **At-risk noise.** 131 of 501 catalog rules are inactive-at-current-strictness but have
   deltas. Cap the status list or summarize by section; do not return 131 ids in every status.
6. **Privacy.** The live filter contains user-authored names and base types. Keep sessions,
   exports, and generated fixtures out of git and out of reports.
7. **Fake-app tests.** Extend the fake app with one custom conditional rule, duplicate names,
   a sound/effect/minimap value, a style combo, a tier list, and a BTM layer before Stage B.

## 8. Suggested order

1. Stage B stable ids + full appearance read/write + clearing + style combo handling.
   - B1 read-only catalog: implemented.
   - S0a edit journal + idempotency: implemented.
2. Stage C tier lists and BTM.
3. Stage D custom rules, conditions, sections, and ordering.
4. A second live acceptance pass on `scibob baza`, using dry runs and restoring the cloud
   iteration 0 state after the test.

Do not merge Stage B-D into `fb_edit_rules` without `expectedRevision`, dry run, pre/post
snapshots, and postcondition rollback. The current atomic batch/rollback path is the main
reason the large filter is safe to edit.
