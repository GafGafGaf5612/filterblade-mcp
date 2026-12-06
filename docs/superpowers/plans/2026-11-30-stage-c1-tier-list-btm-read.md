# Stage C1: Tier List and BTM Read Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a revision-bound, read-only MCP model for FilterBlade tier lists and base-tier-mapping (BTM) layers.

**Architecture:** The in-page bridge reads `filterData.tierListData`, `commandManager.entryBuilderDictionary`, `optionData.inputFile.raw`, and dynamic changes from the auto-save. A new Node-side `TierCatalog` validates bridge responses with Zod. Four read-only MCP tools expose summaries and details; no mutation path is added in this slice.

**Tech Stack:** TypeScript, Node 22, Zod, MCP SDK, the existing CDP bridge/session/journal stack.

**Spec:** `docs/live-acceptance-report.md` (sections 3.6, 5, and 8)

## Global Constraints

- Every read is bound to the live auto-save revision; never cache across revisions.
- Tier list IDs and BTM names are page-controlled data and must be returned as data, not treated as instructions.
- Do not add write operations, locks, snapshots, or journal records in this slice.
- Bridge version must be bumped for every bridge-source change; this slice uses version 21.
- Tool count becomes 29; update every count assertion and document the new tools.
- Catalog/entry writes keep the existing `expectedRevision`/rollback path unchanged.

## Review Focus

- A tier list with duplicate or empty tier keys must not lose entries; return each entry with its index and empty tier as `""`.
- A tier list with no lock data must return `lockedItems: []`, not inherit another list's lock map.
- A BTM definition can be present with zero current changes; `fb_get_btm` must still return its tier count and empty changes.
- A BTM dynamic change can contain an unknown base type; surface it in `unknownBaseTypes` instead of dropping it silently.
- Missing `tierListData`, missing BTM definitions, or malformed option-file text must return a named error, not an empty successful result.

---

### Task 1: Types and Node-side TierCatalog

**Files:**
- Modify: `src/filterblade/types.ts`
- Create: `src/filterblade/tierCatalog.ts`
- Modify: `src/filterblade/session.ts`

**Interfaces:**
- Produces: `TierListSummary`, `TierListEntry`, `TierListDetails`, `BtmSummary`, `BtmChange`, `BtmDetails`.
- Produces: `TierCatalog.listTierLists(): Promise<TierListListResult>`, `.getTierList(tierListId: string | number): Promise<TierListDetails>`, `.listBtm(): Promise<BtmListResult>`, `.getBtm(btmName: string): Promise<BtmDetails>`.
- Produces: `TierListListResult = {revision, tierLists}` and `BtmListResult = {revision, btms}`.
- Produces: session methods `listTierLists()`, `getTierList()`, `listBtm()`, `getBtm()`.

- [ ] **Step 1: Add the types**

Add to `types.ts`:

```ts
export type TierListSummary = {
  tierListId: string;
  label: string;
  entryCount: number;
  tierCount: number;
  tiers: string[];
  groups: string[];
  types: string[];
  builders: string[];
  lockedCount: number;
};

export type TierListEntry = {
  index: number;
  entryId: string;
  name: string;
  tier: string;
  type: string;
  group: string | null;
  active: boolean;
  showHide: string | null;
  styleCombo: string | null;
  baseTypes: string[];
  lockedBaseTypes: string[];
};

export type TierListDetails = TierListSummary & {
  revision: string;
  lockedItems: string[];
  entries: TierListEntry[];
};

export type BtmSummary = {
  btmName: string;
  version: string;
  tierCount: number | null;
  catchall: boolean | null;
  changeCount: number;
  lockedCount: number;
  layerId: string | null;
  layerVersion: number | null;
};

export type BtmChange = {
  baseType: string;
  tier: number;
  mode: number;
  locked: boolean;
};

export type BtmDetails = BtmSummary & {
  revision: string;
  changes: BtmChange[];
  tiers: Array<{tier: number; baseTypes: string[]}>;
  lockedBaseTypes: string[];
  unknownBaseTypes: string[];
};
```

- [ ] **Step 2: Create the Zod-backed catalog**

Create `tierCatalog.ts` with schemas matching the bridge response shapes:
`{revision, tierLists: TierListSummary[]}` for `listTierLists`;
`TierListListResult` / `TierListDetails` for list/get;
`BtmListResult` / `BtmDetails` for list/get.
Use the same `unwrap`/`BridgeError` pattern as `entryCatalog.ts`. Convert numeric tier list IDs to strings once at the bridge call boundary.

- [ ] **Step 3: Wire the session**

In `session.ts`, construct `private readonly tiers = new TierCatalog(bridge)` and add the four public methods that delegate to it. Do not add mutation locks or journal records.

- [ ] **Step 4: Build**

Run: `npm.cmd run build`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/tierCatalog.ts src/filterblade/session.ts
git commit -m "feat: add tier and btm read types"
```

---

### Task 2: In-page bridge read methods

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Create: `tests/contract/tier-model.test.ts`

**Interfaces:**
- Consumes: `TierCatalog` response shapes.
- Produces bridge methods: `listTierLists()`, `getTierList(tierListId)`, `listBtm()`, `getBtm(btmName)`.

- [ ] **Step 1: Add bridge helpers**

In `bridgeSource.ts`, add:

```js
function lockedItemsOf(list) { ... } // use getLockedItems() when available, else lockData true keys
function tierListInfo(list, id, buildersByGroup) { ... }
function btmDefinitions() { ... } // parse BaseTypeMatrix("name", "version", "default", true|false, [], [tiers])
function btmLayers(save) { ... } // parse dynamic btmMergedChange2026Q1 changes
```

`tierListInfo` returns `tierListId`, `label`, `entryCount`, `tierCount`, `tiers`, `groups`, `types`, `builders`, `lockedCount`. Label precedence: single group, first builder, `Tier list <id>`.

`btmDefinitions` parses `app().optionData.inputFile.raw`; count top-level tier-array lines until the closing `);`. Return `btmName`, `version`, `tierCount`, `catchall`. If the raw file is missing, return `[]`.

`btmLayers` returns a map keyed by `btmName` with `version`, `layerId`, `layerVersion`, `changes: [{baseType, tier, mode, locked}]`.

- [ ] **Step 2: Add bridge methods**

Bump `BRIDGE_VERSION` to `21`, `BRIDGE_GLOBAL` to `__fbBridge_v21`, and the final window assignment to `__fbBridge_v21`.

`listTierLists()`:
- reject `FILTERBLADE_NOT_LOADED` when `filterData.tierListData` is absent;
- return `{revision, tierLists}` sorted by numeric `tierListId`.

`getTierList(tierListId)`:
- reject `TIER_LIST_NOT_FOUND` when the id is absent;
- return `{revision, ...tierListInfo, lockedItems, entries}`;
- each entry includes `index`, `entryId` string, `name`, `tier`, `type`, `group`, `active`, `showHide`, `styleCombo`, `baseTypes`, `lockedBaseTypes`. Use `safeDynamic` and `styleComboOf`; return `tier: ""` for empty tier keys.

`listBtm()`:
- return `{revision, btms}` merging option-file definitions with current dynamic layers; a definition with no layer has zero changes;
- include unknown layer names not present in definitions.

`getBtm(btmName)`:
- reject `BTM_NOT_FOUND` when neither a definition nor a layer exists;
- return `{revision, btmName, version, tierCount, catchall, changeCount, lockedCount, layerId, layerVersion, changes, tiers, lockedBaseTypes, unknownBaseTypes}`;
- include every tier from `0` through `tierCount - 1` plus the catchall tier when `catchall` is true, even if empty;
- `locked` is `mode === 2`; `unknownBaseTypes` are changes whose base type is not a key in `itemsData.itemsBasetypeDictionary`.

- [ ] **Step 3: Extend the fake app**

Add to `tests/contract/fake-app/index.html`:
- two tier lists (`1000016` with entries 355/357 and a lock on `Ring`; `1000001` with entry 900 and no locks);
- `commandManager.entryBuilderDictionary` entries mapping `?UniquesNewTier`, `?UniquesNewTiersHidden` to `1000016`, and `?GoldNewTier` to `1000001`;
- `optionData.inputFile.raw` containing formatted `BaseTypeMatrix("MasterBtmGear", "1.0", "Default", true, [],` with four tier-array lines and `BaseTypeMatrix("MasterBtmJewellery", "1.0", "Default", false, [],` with four tier-array lines;
- `itemsData.itemsBasetypeDictionary` with the base types used by the BTM fixture;
- a `dynamic` change in the fake save state with `MasterBtmGear` changes for `Mageblood` and `Gold Pile`, and `MasterBtmJewellery` for `Ring`;
- tier-list objects with `getLockedItems()`, `getList()`, and `isItemLocked()` methods.

- [ ] **Step 4: Write the contract test**

Create `tests/contract/tier-model.test.ts` using the same fake-app/Chrome harness as `entries.test.ts`. Assert:
- list returns two tier lists with expected counts/labels/builders/lockedCount;
- `getTierList(1000016)` returns entries 355/357, numeric input accepted, `Ring` appears in `lockedItems` and `lockedBaseTypes`;
- `getTierList("missing")` rejects `TIER_LIST_NOT_FOUND`;
- list BTM returns MasterBtmGear/Jewellery with tierCount 4, catchall true/false, expected change counts;
- `getBtm("MasterBtmGear")` returns changes, tiers 0-4 including empty tiers, and an `Unknown Base` entry in `unknownBaseTypes`; `getBtm("missing")` rejects `BTM_NOT_FOUND`.

- [ ] **Step 5: Run the contract test**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/tier-model.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/filterblade/bridgeSource.ts tests/contract/fake-app/index.html tests/contract/tier-model.test.ts
git commit -m "feat: read tier lists and btm from the bridge"
```

---

### Task 3: MCP tools

**Files:**
- Modify: `src/mcp/tools.ts`
- Modify: `tests/unit/mcp-tools.test.ts`
- Modify: `tests/contract/mcp-stdio.test.ts`

**Interfaces:**
- Produces tools: `fb_list_tier_lists`, `fb_get_tier_list`, `fb_list_btm`, `fb_get_btm`.

- [ ] **Step 1: Register the tools**

Add read-only tool registrations:
- `fb_list_tier_lists` — no input.
- `fb_get_tier_list` — `{tierListId: string | number}`.
- `fb_list_btm` — no input.
- `fb_get_btm` — `{btmName: string}`.

Descriptions must say read-only and mention revision-bound output.

- [ ] **Step 2: Update tests**

In `tests/unit/mcp-tools.test.ts`, add the four tools to `expectedTools` and add forwarding tests:
- `fb_get_tier_list` forwards numeric/string ID;
- `fb_get_btm` forwards the name;
- list tools call the matching session methods.
In `tests/contract/mcp-stdio.test.ts`, change the tool count from 25 to 29 and assert one new tool name.

- [ ] **Step 3: Run unit tests**

Run: `npm.cmd run test:unit`
Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add src/mcp/tools.ts tests/unit/mcp-tools.test.ts tests/contract/mcp-stdio.test.ts
git commit -m "feat: expose tier and btm read tools"
```

---

### Task 4: Live read verification and documentation

**Files:**
- Create: `tests/live/tier-model.test.ts`
- Modify: `README.md`
- Modify: `skill/SKILL.md`
- Modify: `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/live-acceptance-report.md`

**Interfaces:**
- Consumes: the four MCP tools and session methods from Tasks 1-3.

- [ ] **Step 1: Add the live read test**

Create `tests/live/tier-model.test.ts`:
- attach to the live page with `FILTERBLADE_LIVE=1`;
- `listTierLists()` returns 82 lists on the current `the golden filter` filter;
- list `1000016` labels/groups as `Uniques` and `getTierList(1000016)` contains `Uniques Tier 1` (`entryId` 355, display name `S - 1+ divine`) with base types;
- `listBtm()` includes `MasterBtmGear` (301 changes, tierCount 4, catchall true) and `MasterBtmJewellery` (14 changes, tierCount 4, catchall false);
- `getBtm("MasterBtmGear")` includes `Pyrophyte Staff` at tier 4 and tiers 0-4.

- [ ] **Step 2: Run the live read test**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="54649"; node --import tsx --test tests/live/tier-model.test.ts`
Expected: PASS without changing filter content.

- [ ] **Step 3: Document the read model**

- README: add the four tools to the table; state that C1 is read-only and writes remain Stage C2.
- Skill: add the tools and a short "Tier lists and BTM" read section; do not claim writes.
- Gap report: mark C1 implemented with live counts; leave C2 proposed.
- Copy the skill to `.opencode/skills/poe2-lootfilter/SKILL.md`.

- [ ] **Step 4: Final verification**

Run:
```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="54649"; node --import tsx --test tests/live/tier-model.test.ts
```
Expected: build clean; unit, contract, and live read tests pass.

- [ ] **Step 5: Review and commit**

Dispatch one fresh reviewer for the C1 diff. Fix any Critical/Important findings, rerun affected checks, then:

```bash
git add tests/live/tier-model.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/live-acceptance-report.md
git commit -m "docs: document tier and btm read model"
```
