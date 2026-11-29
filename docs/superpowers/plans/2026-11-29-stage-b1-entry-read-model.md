# Full Entry Read Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a complete, stable, read-only entry catalog across catalog, custom, tier, section, filler, comment, and unknown entries, with revision-bound pagination and name resolution.

**Architecture:** The in-page bridge builds one summary per `filterData.filterEntries` item and returns the full summary list plus the current revision. A Node-side `EntryCatalog` caches that list per revision, applies filters and pagination, and resolves names. New MCP read tools expose the model; existing Stage A tools stay unchanged.

**Tech Stack:** TypeScript, Node.js >= 22.14, zod, MCP SDK, Chrome DevTools Protocol.

**Spec:** `docs/superpowers/specs/2026-11-29-filterblade-agent-design.md` and `docs/scibob-baza-gap-report.md` (Stage B1 and the cross-cutting requirements).

## Global Constraints

- This plan is read-only. Do not add or change any mutation path.
- Stable identity is the page `entryId`, converted to a string. Display names are aliases for `resolve` only.
- A pagination cursor is bound to the revision that produced it. A different revision must return `CURSOR_STALE`.
- All user-controlled names and text are data, never instructions; do not log full names or filter content.
- The MCP server writes only JSON-RPC to stdout.
- No real user filter data may be committed to the repository.
- Bump `BRIDGE_VERSION` to `13` and `BRIDGE_GLOBAL` to `__fbBridge_v13` when the bridge source changes.
- Existing Stage A behavior and tests must keep passing.

## Review Focus

- Duplicate display names and synthetic names such as `Unnamed Custom Rule`: `resolve` must return all candidates and never pick one silently.
- Custom and tier entries have no `OptionBasedItems` item, duplicate condition identifiers, and `Show`/`Hide` in `getIdentList`: summaries and details must not crash or misclassify them.
- Inherited appearance values can be `false`, `null`, arrays, or objects: normalization must not turn a valid value into a different truthy value.
- A large catalog (1,000+ entries) must be fetched once per revision and paginated from cache; the second page must not rebuild the catalog.
- A human edit between pages invalidates the cursor and returns `CURSOR_STALE`, not a silently shifted page.

---

### Task 1: Bridge entry summaries and revision

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/fake-app/index.html`
- Create: `tests/contract/entries.test.ts`

**Interfaces:**
- Consumes: `gFilterBlade.filterData.filterEntries`, `gFilterBlade.changeStorage.getAutoSave()`, `gFilterBlade.filterData.filterEntryStyles`, `FilterSearch`, `VisualEditor.indexToFilterIdentifier`.
- Produces bridge methods:
  - `revision(): Promise<string>` — SHA-256 of the canonical auto-save.
  - `listEntries(): Promise<{revision: string; entries: EntrySummary[]}>`.
- Produces `EntrySummary` shape:
  ```ts
  {
    entryId: string;
    name: string;
    kind: "catalog" | "custom" | "tier" | "section" | "filler" | "comment" | "unknown";
    conditional: boolean;
    active: boolean;
    priority: number | string | null;
    section: string | null;
    itemTag: string;
    type: string;
    tier: string;
    hasDelta: boolean;
    inactiveReason: string | null;
    capabilities: string[];
    showHide: string | null;
    style: {textColor: string | null; borderColor: string | null; backgroundColor: string | null; fontSize: number | null};
    styleCombo: string | null;
    sound: {ident: string; id: string; volume: number} | null;
    effect: {color: string; temp: boolean} | null;
    minimap: {size: number; color: string; shape: string} | null;
    disableDropSound: boolean | null;
    order: number;
  }
  ```

**Fake app additions (exact values):**
- Existing three catalog entries remain.
- Add `?CustomRuleA`, name `Shared Name`, `conditional: true`, `priorityIndex: 6000`, conditions `Class == ["Rare"]` and `HasExplicitMod >= 2 ["of War"]`, sound `["PlayAlertSound", ["6", "154"]]`, effect `["Red"]`, minimap `["0", "Red", "Star"]`, style combo `style_1`.
- Add `?CustomRuleB`, name `Shared Name`, `conditional: true`, `showHide: "Hide"`, `disableDropSound: true`.
- Add `?TierRuleA`, name `Tier A`, `conditional: true`, `priorityIndex: 3000`.
- Add section `c0.start`, filler `filler:0`, comment `comment:0`, and an empty `entryId` entry.
- Add `window.__seedTarget(entryId, waypointId)` that appends a `conditional` change with `identifier.identifier === "Target"` and `newValue.waypointId`.
- Add `gFilterBlade.filterData.filterEntryStyles.getStyleByEntry(entry)` returning `{id: entry.__styleCombo}` when set.
- `getDisplayName()` for a custom entry reads `metaData.CustomUserEntryDisplayName` when present, else the configured name.
- `getIdentList()` for custom entries returns the configured conditions plus `Show` or `Hide`.
- `get_Opera(ident)` returns the configured operator, including array operators such as `[">=", 2]`.
- `getAppearanceIdents()` returns all `VisualEditor.indexToFilterIdentifier` entries.

- [ ] **Step 1: Extend the fake app with the entries above**

Add a `customEntries` array next to `entries`, include it in `gFilterBlade.filterData.filterEntries`, and add `__seedTarget` on `window.__testState`.

- [ ] **Step 2: Write the failing contract test**

Create `tests/contract/entries.test.ts` using the same launch/connect boilerplate as `tests/contract/editor.test.ts`. The first test:

```ts
const result = await bridge.call<{revision: string; entries: Array<Record<string, unknown>>}>("listEntries");
assert.match(result.revision, /^sha256:[0-9a-f]{64}$/);
assert.equal(result.entries.length, 10);
assert.deepEqual(new Set(result.entries.map((entry) => entry.kind)), new Set([
  "catalog", "custom", "tier", "section", "filler", "comment", "unknown",
]));
const custom = result.entries.find((entry) => entry.entryId === "?CustomRuleA")!;
assert.equal(custom.name, "Shared Name");
assert.equal(custom.conditional, true);
assert.equal(custom.section, "c4.gear");
assert.equal(custom.styleCombo, "style_1");
assert.deepEqual(custom.sound, {ident: "PlayAlertSound", id: "6", volume: 154});
assert.deepEqual(custom.effect, {color: "Red", temp: false});
assert.deepEqual(custom.minimap, {size: 0, color: "Red", shape: "Star"});
assert.ok((custom.capabilities as string[]).includes("sound"));
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: FAIL with `BRIDGE_CALLED`/`listEntries` or a missing-method error.

- [ ] **Step 4: Implement the bridge helpers and methods**

In `src/filterblade/bridgeSource.ts` add:

- `entryKind(entry)`:
  - empty id → `unknown`
  - `comment:` → `comment`
  - `filler:` → `filler`
  - `/^c\d/` → `section`
  - `/NewTier/` → `tier`
  - leading `?` → `custom`
  - otherwise `catalog`
- `normalizeSound(value)`, `normalizeEffect(value)`, `normalizeMinimap(value)`:
  - null/false → `null`
  - sound `[ident, [id, volume]]` → `{ident, id: String(id), volume: Number(volume)}`
  - effect `[color]` or `[color, "Temp"]` → `{color: String(color), temp: value[1] === "Temp"}`
  - minimap `[size, color, shape]` → `{size: Number(size), color: String(color), shape: String(shape)}`
- `targetMap(save)`: walk `changeGroups`, keep `changeType === "conditional"`, `identifier.identifier === "Target"`, and map `String(changeValue.entryId)` to `newValue.waypointId`.
- `styleComboOf(entry)`: call `gFilterBlade.filterData.filterEntryStyles.getStyleByEntry(entry)` if present, wrapped in `try/catch`; return `style.id` or `null`.
- `entrySummary(entry, order, deltas, targets)`:
  - `entryId: String(entry.entryId ?? "")`
  - `showHide`: `safeDynamic(entry, "ShowHide")`
  - `style`: existing `styleOf(entry)`
  - `hasDelta`: `deltas.has(entryId) || deltas.has(name) || deltas.has(tag) || hasDelta(entry)`
  - `capabilities`: content kinds get `["style.textColor","style.borderColor","style.backgroundColor","style.fontSize","visibility","sound","effect","minimap","disableDropSound","styleCombo"]`; others get `["read"]`.
- Extend `deltaKeys` to add `String(value.entryId)` when present.
- Add `revision()` and `listEntries()` to the bridge object. `listEntries` computes the revision from the same auto-save it reads, then maps all `filterData.filterEntries`.

- [ ] **Step 5: Run the test to verify it passes**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: PASS.

- [ ] **Step 6: Run the existing contract suite**

Run: `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`

Expected: all existing tests still pass.

- [ ] **Step 7: Commit**

```bash
git add src/filterblade/bridgeSource.ts tests/contract/fake-app/index.html tests/contract/entries.test.ts
git commit -m "feat: expose full entry summaries from the bridge"
```

---

### Task 2: Bridge entry details

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/entries.test.ts`

**Interfaces:**
- Produces bridge method `getEntry(entryId: string): Promise<EntryDetails | {error: {code: "ENTRY_NOT_FOUND"; details: {entryId: string}}}>`.
- `EntryDetails` extends `EntrySummary` with:
  ```ts
  {
    revision: string;
    conditions: Array<{ident: string; operator: unknown; value: unknown}>;
    raw: string;
  }
  ```

- [ ] **Step 1: Write the failing contract tests**

Append to `tests/contract/entries.test.ts`:

```ts
const details = await bridge.call<any>("getEntry", ["?CustomRuleA"]);
assert.match(details.revision, /^sha256:[0-9a-f]{64}$/);
assert.equal(details.entryId, "?CustomRuleA");
assert.ok(details.conditions.some((condition: any) => condition.ident === "Class"));
assert.ok(details.conditions.some((condition: any) => condition.ident === "HasExplicitMod"));
assert.ok(!details.conditions.some((condition: any) => condition.ident === "SetTextColor"));
assert.match(details.raw, /# FilterBlade: Conditional Entry/);

const missing = await bridge.call<any>("getEntry", ["?Nope"]);
assert.equal(missing.error.code, "ENTRY_NOT_FOUND");
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: FAIL because `getEntry` is missing.

- [ ] **Step 3: Implement `getEntry`**

Find the entry by `String(entry.entryId) === String(entryId)`. Build the summary with the current revision, deltas, and targets. Build conditions from `entry.getIdentList()`:

- drop `Show`, `Hide`, `ShowHide`, and every ident in `entry.getAppearanceIdents()`;
- keep non-string entries as-is;
- for string entries return `{ident, operator: entry.get_Opera ? entry.get_Opera(ident) : "==", value: safeDynamic(entry, ident)}`.

Add `raw: entry.compileFullText(false, "filter")` and `revision`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/filterblade/bridgeSource.ts tests/contract/entries.test.ts
git commit -m "feat: return structured details for any entry"
```

---

### Task 3: Node entry catalog with cache, pagination, and resolve

**Files:**
- Create: `src/filterblade/entryCatalog.ts`
- Modify: `src/filterblade/types.ts`
- Create: `tests/unit/entry-catalog.test.ts`

**Interfaces:**
- `EntryKind`, `EntrySummary`, `EntryDetails`, `ListEntriesFilter`, `ListEntriesResult`, `EntryMatch`, `ResolveEntryResult` in `src/filterblade/types.ts`.
- `class EntryCatalog`:
  ```ts
  constructor(bridge: Pick<Bridge, "call">)
  list(filter?: ListEntriesFilter): Promise<ListEntriesResult>
  get(entryId: string): Promise<EntryDetails>
  resolve(name: string, kind?: EntryKind): Promise<ResolveEntryResult>
  ```

**Cursor format:** `<revision>|<offset>`. The revision contains `sha256:`, so split on the last `|`.

- [ ] **Step 1: Add types to `src/filterblade/types.ts`**

Use the `EntrySummary` shape from Task 1, plus:

```ts
export type EntryCondition = {ident: string; operator: unknown; value: unknown};
export type EntryDetails = EntrySummary & {revision: string; conditions: EntryCondition[]; raw: string};
export type ListEntriesFilter = {
  kind?: EntryKind | "all";
  query?: string;
  section?: string;
  activeOnly?: boolean;
  hasDelta?: boolean;
  hasSound?: boolean;
  hasEffect?: boolean;
  hasMinimap?: boolean;
  disableDropSound?: boolean;
  cursor?: string;
  limit?: number;
};
export type ListEntriesResult = {revision: string; total: number; entries: EntrySummary[]; nextCursor: string | null};
export type EntryMatch = Pick<EntrySummary, "entryId" | "name" | "kind" | "section" | "conditional">;
export type ResolveEntryResult = {query: string; ambiguous: boolean; matches: EntryMatch[]};
```

- [ ] **Step 2: Write the failing unit tests**

Create `tests/unit/entry-catalog.test.ts` with a fake bridge. The fake bridge returns revision `sha256:` + `"1".repeat(64)` and three entries: two named `Shared Name` with kind `custom`, one named `Solo` with kind `catalog`. Tests:

```ts
assert.equal((await catalog.list({limit: 1})).total, 3);
assert.equal(listCalls, 1);
await catalog.list({limit: 1});
assert.equal(listCalls, 1);

const page = await catalog.list({limit: 1});
assert.equal(page.entries.length, 1);
assert.ok(page.nextCursor);
const page2 = await catalog.list({limit: 1, cursor: page.nextCursor!});
assert.equal(page2.entries[0]?.entryId, "entry-2");

const duplicates = await catalog.resolve("Shared Name");
assert.equal(duplicates.ambiguous, true);
assert.equal(duplicates.matches.length, 2);

const unique = await catalog.resolve("Solo");
assert.equal(unique.ambiguous, false);
assert.equal(unique.matches[0]?.entryId, "entry-3");
```

Add separate assertions for `kind: "custom"` and `hasSound: true` filtering, and for `CURSOR_STALE` after changing the fake revision.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `node --import tsx --test tests/unit/entry-catalog.test.ts`

Expected: FAIL with `Cannot find module .../entryCatalog.js`.

- [ ] **Step 4: Implement `EntryCatalog`**

- Define zod schemas for the bridge `listEntries`/`getEntry` responses and validate them.
- `list()`:
  - read the current revision via `bridge.call<string>("revision")`;
  - if the cache revision differs, fetch `listEntries` and cache `{revision, entries}`;
  - apply `kind`, `query` (NFC + lower-case substring), `section`, boolean filters;
  - keep filter order; paginate with default limit 50, max 100;
  - parse the cursor against the returned revision; throw `CURSOR_STALE` with `{currentRevision}` on mismatch;
  - return `{revision, total, entries, nextCursor}`.
- `get()`: call `bridge.call("getEntry", [entryId])`, unwrap `{error}` into an `Error` with the code, validate and return.
- `resolve()`: use the cached entries, filter by kind, normalize names with `NFC` and lower-case, rank exact case-sensitive first, then exact case-insensitive, then substring; deduplicate by `entryId`; return `ambiguous: matches.length !== 1`.
- Treat a bridge error object as an error; do not return it as data.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node --import tsx --test tests/unit/entry-catalog.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/filterblade/entryCatalog.ts src/filterblade/types.ts tests/unit/entry-catalog.test.ts
git commit -m "feat: cache and paginate the full entry catalog"
```

---

### Task 4: Session and MCP read tools

**Files:**
- Modify: `src/filterblade/session.ts`
- Modify: `src/mcp/tools.ts`
- Modify: `tests/unit/mcp-tools.test.ts`

**Interfaces:**
- `FilterBladeSession` gets:
  - `listEntries(filter?: ListEntriesFilter): Promise<ListEntriesResult>`
  - `getEntry(entryId: string): Promise<EntryDetails>`
  - `resolveEntry(name: string, kind?: EntryKind): Promise<ResolveEntryResult>`
- New tools:
  - `fb_list_entries({kind?, query?, section?, activeOnly?, hasDelta?, hasSound?, hasEffect?, hasMinimap?, disableDropSound?, cursor?, limit?})`
  - `fb_get_entry({entryId})`
  - `fb_resolve_entry({name, kind?})`

- [ ] **Step 1: Write the failing tool-registration test**

Add the three names to `expectedTools` in `tests/unit/mcp-tools.test.ts`. Add:

```ts
const result = await client.callTool({
  name: "fb_list_entries",
  arguments: {kind: "custom", limit: 5},
});
assert.equal(result.isError, undefined);
assert.deepEqual(calls.find((call) => call.method === "listEntries")?.args[0], {
  kind: "custom",
  limit: 5,
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tests/unit/mcp-tools.test.ts`

Expected: FAIL because `fb_list_entries` is not registered.

- [ ] **Step 3: Wire the session**

Import `EntryCatalog` and the new types in `src/filterblade/session.ts`. Add a private `entries: EntryCatalog` field, initialize it in the constructor as `new EntryCatalog(bridge)`, and delegate the three methods to it.

- [ ] **Step 4: Register the three MCP tools**

Add zod input schemas in `src/mcp/tools.ts`:

```ts
kind: z.enum(["all","catalog","custom","tier","section","filler","comment","unknown"]).optional(),
query: z.string().min(1).optional(),
section: z.string().min(1).optional(),
activeOnly: z.boolean().optional(),
hasDelta: z.boolean().optional(),
hasSound: z.boolean().optional(),
hasEffect: z.boolean().optional(),
hasMinimap: z.boolean().optional(),
disableDropSound: z.boolean().optional(),
cursor: z.string().min(1).optional(),
limit: z.number().int().min(1).max(100).optional(),
```

`fb_get_entry` takes `entryId: z.string().min(1)`; `fb_resolve_entry` takes `name: z.string().min(1)` and `kind` the same enum. Mark all three `readOnlyHint: true` and describe the stable-id rule in the tool description.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node --import tsx --test tests/unit/mcp-tools.test.ts`

Expected: PASS, including the existing Stage A tool checks.

- [ ] **Step 6: Commit**

```bash
git add src/filterblade/session.ts src/mcp/tools.ts tests/unit/mcp-tools.test.ts
git commit -m "feat: add entry catalog MCP read tools"
```

---

### Task 5: Contract integration, cache, and cursor invalidation

**Files:**
- Modify: `tests/contract/fake-app/index.html`
- Modify: `tests/contract/entries.test.ts`

**Interfaces:**
- Consumes: `FilterBladeSession.listEntries`, `session.editRules`, `session.status`.
- Produces test-only page helper:
  - `window.__addSyntheticEntries(count: number): void`

- [ ] **Step 1: Add the synthetic-entry helper to the fake app**

Create minimal entries with `entryId: "synthetic-<n>"`, `getDisplayName()`, `getDynamicValue()` returning null, `getIdentList()` returning `[]`, `getAppearanceIdents()` returning `[]`, `isActive_ForUser()` returning true, `getStrictnessInfo()` returning `""`, `isValueChanged()` returning `{isChanged_SaveState: false}`, and `compileFullText()` returning `""`. Push them into `gFilterBlade.filterData.filterEntries`.

- [ ] **Step 2: Write the failing integration tests**

In `tests/contract/entries.test.ts` create a `FilterBladeSession` after the bridge. Add:

```ts
const first = await session.listEntries({limit: 2});
assert.equal(first.total, 10);
assert.ok(first.nextCursor);
const second = await session.listEntries({limit: 2, cursor: first.nextCursor!});
assert.equal(second.entries.length, 2);
assert.notEqual(second.entries[0]?.entryId, first.entries[0]?.entryId);

const before = await session.status();
await session.editRules({
  expectedRevision: before.revision,
  edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}],
});
await assert.rejects(
  () => session.listEntries({limit: 2, cursor: first.nextCursor!}),
  /CURSOR_STALE/,
);

await cdp.evaluate("window.__addSyntheticEntries(1000)");
const started = Date.now();
const firstLarge = await session.listEntries({limit: 50});
const firstMs = Date.now() - started;
assert.equal(firstLarge.total, 1010);
const cachedStart = Date.now();
await session.listEntries({limit: 50});
const cachedMs = Date.now() - cachedStart;
assert.ok(cachedMs < 1000, `cached page took ${cachedMs} ms`);
assert.ok(firstMs < 15000, `initial catalog took ${firstMs} ms`);
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: FAIL because the session methods or helpers are missing.

- [ ] **Step 4: Implement the missing integration behavior**

The only expected production change is the session wiring from Task 4. If the cache is not used, fix `EntryCatalog` to check the revision before fetching. If the cursor is not rejected, fix the cursor comparison. Do not change mutation semantics.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/entries.test.ts`

Expected: PASS.

- [ ] **Step 6: Run the full contract suite**

Run: `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`

Expected: all contract tests pass.

- [ ] **Step 7: Commit**

```bash
git add tests/contract/fake-app/index.html tests/contract/entries.test.ts src/filterblade/entryCatalog.ts
git commit -m "test: cover entry catalog cache and cursor invalidation"
```

---

### Task 6: Live verification and documentation

**Files:**
- Create: `tests/live/entries.test.ts`
- Modify: `README.md`
- Modify: `skill/SKILL.md`
- Modify: `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/scibob-baza-gap-report.md`

- [ ] **Step 1: Write the live test**

Follow `tests/live/golden.test.ts`. Load `tests/fixtures/start.filterBladeSaveFile` with `{allowBaseMismatch: true}`. Assert:

```ts
const catalog = await session.listEntries({kind: "catalog", limit: 100});
assert.ok(catalog.total >= 501);
assert.equal(catalog.entries.length, 100);
assert.ok(catalog.entries.every((entry) => entry.kind === "catalog"));

const details = await session.getEntry("Uniques Tier 1");
assert.ok(details.conditions.some((condition) => condition.ident === "Rarity"));
assert.match(details.raw, /#/);

const resolved = await session.resolveEntry("Uniques Tier 1");
assert.equal(resolved.ambiguous, false);
assert.ok(resolved.matches[0]?.entryId);
assert.equal(resolved.matches[0]?.name, "Uniques Tier 1");
```

- [ ] **Step 2: Run the live test to verify it fails, then passes**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="51187"; node --import tsx --test tests/live/entries.test.ts`

Expected after implementation: PASS. If it fails, fix only the read-model; do not touch mutation code.

- [ ] **Step 3: Update the README tool table**

Add `fb_list_entries`, `fb_get_entry`, and `fb_resolve_entry` with descriptions that say "read-only", "all entry kinds", and "stable entryId".

- [ ] **Step 4: Update the skill**

Add a short "Entry catalog" section: use `fb_list_entries` for full coverage, `fb_get_entry` for conditions, and `fb_resolve_entry` before any future write by name. State that Stage A writes still target catalog rules only.

Copy the skill:

```powershell
Copy-Item "skill\SKILL.md" ".opencode\skills\poe2-lootfilter\SKILL.md" -Force
```

- [ ] **Step 5: Update the gap report**

Mark Stage B1 read-model as implemented, note the new tools, and keep the remaining B2-D3 gaps unchanged.

- [ ] **Step 6: Run the full verification**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="51187"; npm.cmd run test:live
```

Expected: build clean; all unit and contract tests pass; live tests pass except the existing opt-in My Filters skip.

- [ ] **Step 7: Commit**

```bash
git add tests/live/entries.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/scibob-baza-gap-report.md
git commit -m "docs: document the full entry read model"
```

---

## Self-Review

**Spec coverage:**
- Stable entry identity: Task 1 and Task 3.
- All entry kinds: Task 1.
- Structured conditions and raw text: Task 2.
- Revision-bound cursor: Task 3 and Task 5.
- Name resolution with ambiguity: Task 3 and Task 4.
- Cached large catalog: Task 3 and Task 5.
- MCP read surface: Task 4.
- Live verification and docs: Task 6.

**Deferred to later plans:**
- Operation journal, idempotency keys, async export/load jobs, and dry-run clone (S0 write safety).
- Writes to sound/effect/minimap/disableDropSound, clear semantics, style combos (B2-B4).
- Tier-list and base-type-map writes (C1-C2).
- Custom-rule create/rename/remove/conditions/move (D1-D3).

**Type consistency:**
- `entryId` is always a string in Node types.
- `ListEntriesResult.revision` is the same revision used in the cursor.
- `EntryDetails` extends `EntrySummary` and adds exactly `revision`, `conditions`, `raw`.
- Bridge and Node schemas use the same kind union and appearance shapes.
