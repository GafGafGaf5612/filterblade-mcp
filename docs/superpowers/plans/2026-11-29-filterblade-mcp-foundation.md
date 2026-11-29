# FilterBlade MCP — Foundation (Stage A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local MCP server that attaches to a visible FilterBlade session, edits rule appearance/visibility through FilterBlade's own editor, saves/loads state, works with My Filters, and exports all seven strictness files with real names.

**Architecture:** Node/TypeScript MCP stdio server → CDP client → visible Chrome with a dedicated profile → FilterBlade SPA → an injected bridge that calls FilterBlade's own `gFilterBlade`/`FilterSearch`/`VisualEditor` objects. The live page is the working copy; `state/current.filterBladeSaveFile` is a checkpoint; snapshots are history. Every mutation is revision-checked, snapshotted before/after, postcondition-checked, and rolled back on unexpected changes.

**Tech Stack:** Node >= 22.14, TypeScript ESM, `@modelcontextprotocol/sdk`, `zod`, `ws`, `node:test` via `tsx`, system Chrome via CDP.

**Spec:** `docs/superpowers/specs/2026-11-29-filterblade-agent-design.md`

## Global Constraints

- Node.js >= 22.14 on Windows 10/11 with Chrome installed (Node 24 is used separately for REA).
- TypeScript ESM; no native dependencies; no Playwright/Puppeteer.
- Visible Chrome only; dedicated profile at `%LOCALAPPDATA%\poe2-filter-agent\chrome-profile`; never the user's default profile.
- CDP domains limited to `Target`, `Runtime`, `Page`, `Browser.getVersion`; never enable `Network`, `Fetch`, or `Storage`; never read cookies.
- No generic JS-eval MCP tool; only the fixed bridge contract.
- Never read, log, or return the OAuth token.
- MCP stdout contains only JSON-RPC; diagnostics go to stderr and `state/logs/*.jsonl`.
- Every mutation requires `expectedRevision`, takes pre/post snapshots, checks postconditions, and rolls back on mismatch.
- Source of truth is the live page; `state/current.filterBladeSaveFile` is a checkpoint.
- Edits use FilterBlade's native objects; never DOM-click automation.
- Export names are real: `name` → `display_name` (unless `Untitled filter`) → `filterName` → `filterBranch.displayName`.
- One FilterBlade tab; one MCP server per browser via lockfile.
- All file writes are confined to the project root and are atomic (temp + rename, retry on Windows `EPERM`/`EBUSY`).

## Review Focus

These are the failure modes most likely to hurt a real user. Each is pinned by a test in the task that owns the code.

1. **Human edits between agent calls.** A manual edit creates a new revision; the next mutation must fail with `STATE_CHANGED`, write a `human@<timestamp>` snapshot, and never silently overwrite it. Test in Task 7.
2. **A native `confirm()`/`alert()` blocks the page.** The tool must dismiss it and return `DIALOG_BLOCKED` instead of hanging. Test in Tasks 4 and 7.
3. **The site's internal API changed.** An unknown fingerprint must switch to read-only and refuse mutations until `fb_self_test` passes. Test in Task 5.
4. **A rule is inactive at the current strictness.** The edit must be refused with `RULE_INACTIVE` unless `allowInactive: true`; the site may drop the delta on reload. Test in Task 7.
5. **A path escapes the project or overwrites an unrelated file.** `save_state`/`load_state`/`export` must reject with `PATH_OUTSIDE_PROJECT` and snapshot before overwriting anything. Test in Tasks 2 and 3.

---

## File Structure

```
poefilter/
  package.json
  tsconfig.json
  .gitignore
  opencode.json
  src/
    core/
      revision.ts          # canonical JSON + revision hash
      naming.ts            # real export names + sanitization
      paths.ts             # project-root confinement
      result.ts            # ok/error result helpers
    state/
      store.ts             # current save, snapshots, index.jsonl
    browser/
      launcher.ts          # find Chrome, launch detached, DevToolsActivePort, lockfile
      cdp.ts               # ws client, evaluate/callFunctionOn, timeouts, target selection
      dialog.ts            # Page.javascriptDialogOpening guard
    filterblade/
      bridgeSource.ts      # in-page JS bridge (plain JS string)
      bridge.ts            # inject/call/selfCheck/fingerprint
      fingerprint.ts       # fingerprint + verified list
      session.ts           # status/open/list/get/edit/save/load/export/MyFilters
      myfilters.ts         # My Filters-specific mapping/validation
    mcp/
      server.ts            # McpServer + stdio
      tools.ts             # tool registration and zod schemas
  skill/
    SKILL.md
  tests/
    unit/
    contract/
      fake-app/
    live/
    fixtures/
      start.filterBladeSaveFile
      expected/
  state/                   # gitignored runtime data
  filters/                 # generated artifacts
  docs/
    superpowers/specs/2026-11-29-filterblade-agent-design.md
    superpowers/plans/2026-11-29-filterblade-mcp-foundation.md
    rea-notes.md
    troubleshooting.md
```

Stage B (appearance: sounds/effects/minimap/Disable/global styles) and Stages C/D (tier lists, custom rules) will be separate plans that extend `bridgeSource.ts` and `session.ts`; do not add them here.

---

### Task 1: Bootstrap the project, test harness, and fixtures

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `README.md`
- Create: `tests/unit/smoke.test.ts`
- Create: `tests/fixtures/start.filterBladeSaveFile` (copy of `Untitled filter (1).filterBladeSaveFile`)
- Create: `tests/fixtures/expected/asdasdascxzc_0_Soft.filter` … `_6_Uber Plus Strict.filter` (copies of the user's originals)
- Create: `state/` and `filters/` at runtime (both are gitignored; `StateStore` creates them).

**Interfaces:**
- Produces: npm scripts `build`, `test`, `test:unit`, `test:live`, `start`; TypeScript strict ESM configuration; fixture paths used by later tasks.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "filterblade-mcp",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {"node": ">=22.14"},
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "node --import tsx --test tests/unit/*.test.ts",
    "test:unit": "node --import tsx --test tests/unit/*.test.ts",
    "test:live": "node --import tsx --test tests/live/*.test.ts",
    "start": "node dist/mcp/server.js",
    "dev": "tsx src/mcp/server.ts"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "latest",
    "ws": "^8.18.0",
    "zod": "^3.24.0"
  },
  "devDependencies": {
    "@types/node": "^24.0.0",
    "@types/ws": "^8.5.0",
    "tsx": "^4.19.0",
    "typescript": "^5.7.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}
```

- [ ] **Step 3: Create `.gitignore`**

```text
node_modules/
dist/
state/
filters/
.data/
.env
*.log
spike-out/
```

- [ ] **Step 4: Create the smoke test**

```ts
import test from "node:test";
import assert from "node:assert/strict";

test("test harness runs", () => {
  assert.equal(1 + 1, 2);
});
```

- [ ] **Step 5: Install dependencies and verify the harness**

Run:
```powershell
npm.cmd install
npm.cmd run test:unit
npm.cmd run build
```
Expected: test passes; `tsc` exits 0.

- [ ] **Step 6: Copy fixtures and initialize git**

```powershell
New-Item -ItemType Directory -Force tests\fixtures\expected | Out-Null
Copy-Item "Untitled filter (1).filterBladeSaveFile" "tests\fixtures\start.filterBladeSaveFile"
Copy-Item "asdasdascxzc_*.filter" "tests\fixtures\expected\"
git init
git add .
git commit -m "chore: bootstrap filterblade mcp project"
```

- [ ] **Step 7: Write the plan/spec links in `README.md` and commit**

Add a short README with the goal and links to the spec/plan, then:
```powershell
git add README.md
git commit -m "docs: link design and plan"
```

---

### Task 2: Canonical revision, export naming, and path confinement

**Files:**
- Create: `src/core/revision.ts`
- Create: `src/core/naming.ts`
- Create: `src/core/paths.ts`
- Create: `tests/unit/revision.test.ts`
- Create: `tests/unit/naming.test.ts`
- Create: `tests/unit/paths.test.ts`

**Interfaces:**
- Produces:
  - `canonicalize(value: unknown): string`
  - `revisionOf(value: unknown): string` — returns `sha256:<hex>`
  - `exportBaseName(input: {name?: string; displayName?: string; filterName?: string; branchName?: string}): string`
  - `assertInsideProject(projectRoot: string, candidate: string): string` — returns the resolved absolute path or throws `PathOutsideProjectError`.

- [ ] **Step 1: Write failing tests for stable revisions**

```ts
test("revision is stable across key order", () => {
  const a = {b: 2, a: 1, nested: {y: 2, x: 1}};
  const b = {nested: {x: 1, y: 2}, a: 1, b: 2};
  assert.equal(revisionOf(a), revisionOf(b));
  assert.match(revisionOf(a), /^sha256:[0-9a-f]{64}$/);
});

test("revision changes when a value changes", () => {
  assert.notEqual(revisionOf({a: 1}), revisionOf({a: 2}));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm.cmd run test:unit`
Expected: FAIL because `src/core/revision.ts` does not exist.

- [ ] **Step 3: Implement `canonicalize` and `revisionOf`**

Use a recursive stable JSON serializer (sort object keys, preserve array order) and `node:crypto` `createHash("sha256")`.

- [ ] **Step 4: Write failing tests for real names**

```ts
test("explicit name wins", () => {
  assert.equal(exportBaseName({name: "My Filter", displayName: "Untitled filter", filterName: "NeverSink"}), "My Filter");
});
test("ignores Untitled filter", () => {
  assert.equal(exportBaseName({displayName: "Untitled filter", filterName: "NeverSink"}), "NeverSink");
});
test("falls back to branch name", () => {
  assert.equal(exportBaseName({branchName: "Softcore Semi-Strict Normal"}), "Softcore Semi-Strict Normal");
});
test("sanitizes filesystem characters", () => {
  assert.equal(exportBaseName({name: 'A/B:C*D?E"F<G>H|I'}), "A_B_C_D_E_F_G_H_I");
});
```

- [ ] **Step 5: Implement `exportBaseName` and run the tests**

Rules: `name` → `displayName` unless empty/`Untitled filter` → `filterName` → `branchName`; trim; replace `<>:"/\\|?*` and control chars with `_`; collapse whitespace; max 80 chars; throw `EMPTY_EXPORT_NAME` if empty after sanitization.

- [ ] **Step 6: Write failing path-confinement tests**

```ts
test("rejects traversal", () => {
  assert.throws(() => assertInsideProject("E:/poefilter", "../secret.filter"), /PATH_OUTSIDE_PROJECT/);
});
test("accepts a child path", () => {
  assert.equal(assertInsideProject("E:/poefilter", "filters/a.filter"), "E:\\poefilter\\filters\\a.filter");
});
```

- [ ] **Step 7: Implement `assertInsideProject`, run tests, and commit**

Use `path.resolve` plus `path.relative`; reject absolute paths outside root, `..` escapes, and symlink escapes via `realpath` on the existing parent where possible.

```powershell
npm.cmd run test:unit
git add src/core tests/unit
git commit -m "feat: add revision, export naming, and path confinement"
```

---

### Task 3: State store with snapshots and atomic writes

**Files:**
- Create: `src/state/store.ts`
- Create: `tests/unit/state-store.test.ts`

**Interfaces:**
- Produces:
  - `type SnapshotMeta = {id: string; revision: string; label: string; tool: string; ts: string; parentRevision: string | null}`
  - `class StateStore { constructor(projectRoot: string); writeCurrent(saveState: unknown): Promise<string>; readCurrent(): Promise<unknown | null>; saveSnapshot(saveState: unknown, meta: Omit<SnapshotMeta,"id"|"revision"|"ts">): Promise<SnapshotMeta>; listSnapshots(limit?: number): Promise<SnapshotMeta[]>; readSnapshot(id: string): Promise<unknown>; }`

- [ ] **Step 1: Write failing tests**

```ts
test("deduplicates snapshots by revision", async () => {
  const store = new StateStore(tmp);
  const a = await store.saveSnapshot({a: 1}, {label: "before", tool: "test", parentRevision: null});
  const b = await store.saveSnapshot({a: 1}, {label: "again", tool: "test", parentRevision: null});
  assert.equal(a.id, b.id);
  assert.equal((await store.listSnapshots()).length, 1);
});

test("writes current atomically and reads it back", async () => {
  const store = new StateStore(tmp);
  await store.writeCurrent({hello: "world"});
  assert.deepEqual(await store.readCurrent(), {hello: "world"});
});

test("retains at most 200 snapshots", async () => {
  // write 201 distinct states; list length is 200; oldest is gone
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm.cmd run test:unit`
Expected: FAIL because `StateStore` is missing.

- [ ] **Step 3: Implement `StateStore`**

Paths: `state/current.filterBladeSaveFile`, `state/snapshots/<sha256>.filterBladeSaveFile`, `state/snapshots/index.jsonl`. Write temp file in the same directory, then `rename`; retry `EPERM`/`EBUSY` 5 times with 50 ms backoff. Use `revisionOf` for ids. Append one JSON line per snapshot; dedupe by id; trim to 200 by rewriting the index.

- [ ] **Step 4: Run tests and commit**

```powershell
npm.cmd run test:unit
git add src/state tests/unit/state-store.test.ts
git commit -m "feat: add state store with snapshots and atomic writes"
```

---

### Task 4: Chrome launcher, CDP client, and dialog guard

**Files:**
- Create: `src/browser/launcher.ts`
- Create: `src/browser/cdp.ts`
- Create: `src/browser/dialog.ts`
- Create: `tests/contract/cdp.test.ts` (opt-in via `FILTERBLADE_CONTRACT=1`)

**Interfaces:**
- Produces:
  - `findChrome(): string` — checks `FILTERBLADE_CHROME_PATH`, standard Windows/macOS/Linux paths, then throws `BROWSER_NOT_FOUND`.
  - `launchChrome(options: {profileDir: string; url: string; port?: number}): Promise<{pid: number; port: number}>` — spawns detached, waits for `DevToolsActivePort`.
  - `readDevToolsPort(profileDir: string): Promise<{port: number; browserWsPath: string}>`
  - `class CdpConnection { static connect(endpoint: string): Promise<CdpConnection>; send<T>(method: string, params?: object): Promise<T>; evaluate<T>(expression: string): Promise<T>; callFunctionOn<T>(objectId: string, fn: string, args: unknown[]): Promise<T>; on(event: string, handler: (params: unknown) => void): void; close(): void; }`
  - `selectFilterBladeTarget(endpoint: string): Promise<{targetId: string; webSocketDebuggerUrl: string}>`
  - `listFilterBladeTargets(endpoint: string): Promise<Array<{targetId: string; url: string; webSocketDebuggerUrl: string}>>`
  - `assertSingleAppTab(targets: Array<{url: string}>): void` — throws `MULTIPLE_APP_TABS` if more than one URL starts with the FilterBlade origin.
  - `acquireServerLock(projectRoot: string): Promise<{release: () => Promise<void>}>` — writes `.data/filterblade-mcp.lock` with pid/time; treats a dead pid as stale; throws `LOCKED` if a live lock exists.
  - `installDialogGuard(cdp: CdpConnection, isAgentCallActive: () => boolean, log: (entry: unknown) => void): void` — sends `Page.enable`, listens for `Page.javascriptDialogOpening`; only while `isAgentCallActive()` is true, calls `Page.handleJavaScriptDialog({accept:false})` and records the text. Human-initiated dialogs are left alone.

- [ ] **Step 1: Write tests for the Chrome path resolver and DevToolsActivePort parser**

```ts
test("reads port and browser path", async () => {
  const dir = await mkdtemp(...);
  await writeFile(join(dir, "DevToolsActivePort"), "12345\n/devtools/browser/abc\n");
  assert.deepEqual(await readDevToolsPort(dir), {port: 12345, browserWsPath: "/devtools/browser/abc"});
});
test("rejects a malformed port file", async () => {
  await assert.rejects(() => readDevToolsPort(dirWith("not-a-port\n")), /BROWSER_START_FAILED/);
});
```

- [ ] **Step 2: Implement launcher parsing and run tests**

- [ ] **Step 3: Write a contract test that launches Chrome and evaluates `1+1`**

Run only when `FILTERBLADE_CONTRACT=1`:
```ts
test("evaluates in a real page", async () => {
  const profile = await mkdtemp(...);
  const {port} = await launchChrome({profileDir: profile, url: "about:blank"});
  const target = await selectFilterBladeTarget(`http://127.0.0.1:${port}`);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  assert.equal(await cdp.evaluate("1+1"), 2);
  cdp.close();
});
```

- [ ] **Step 4: Implement CDP request correlation, timeouts, and reconnect**

`send` assigns an id, stores a promise, and rejects after `timeoutMs` (default 10 000; export 120 000). `evaluate` uses `Runtime.evaluate` with `awaitPromise:true`, `returnByValue:true`, `userGesture:true`; throws `CDP_EVALUATION_FAILED` with exception text.

- [ ] **Step 5: Write a contract test for dialog blocking**

Fake page navigates to a `data:text/html` page that calls `confirm("blocked?")`; install guard; evaluate a click handler; assert the promise resolves and the log contains the text, not a hang.

- [ ] **Step 6: Write tests for multi-tab refusal and the server lock**

```ts
test("refuses two app tabs", () => {
  assert.throws(() => assertSingleAppTab([
    {url: "https://www.filterblade.xyz/?game=Poe2"},
    {url: "https://www.filterblade.xyz/?game=Poe1"}
  ]), /MULTIPLE_APP_TABS/);
});
test("lock is exclusive and stale locks are reclaimed", async () => {
  const lock = await acquireServerLock(tmp);
  await assert.rejects(() => acquireServerLock(tmp), /LOCKED/);
  await lock.release();
  await writeFile(join(tmp, ".data/filterblade-mcp.lock"), JSON.stringify({pid: 999999, startedAt: Date.now()}));
  const again = await acquireServerLock(tmp);
  await again.release();
});
```

- [ ] **Step 7: Run contract tests, then commit**

```powershell
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:unit
git add src/browser tests/contract
git commit -m "feat: add chrome launcher, cdp client, and dialog guard"
```

---

### Task 5: Bridge injection, self-check, and fingerprint

**Files:**
- Create: `src/filterblade/bridgeSource.ts`
- Create: `src/filterblade/bridge.ts`
- Create: `src/filterblade/locator.ts`
- Create: `src/filterblade/fingerprint.ts`
- Create: `tests/contract/fake-app/index.html`
- Create: `tests/contract/fake-app/server.ts`
- Create: `tests/contract/bridge.test.ts`

**Interfaces:**
- Produces:
  - `const BRIDGE_VERSION = 1`
  - `const BRIDGE_SOURCE: string` — a plain JS IIFE assigning `window.__fbBridge_v1`.
  - `class Bridge { constructor(cdp: CdpConnection); inject(): Promise<void>; call<T>(method: string, args?: unknown[]): Promise<T>; selfCheck(): Promise<SelfCheckResult>; fingerprint(): Promise<Fingerprint>; }`
  - `type SelfCheckResult = {ok: boolean; missing: string[]; appVersion: string; filterVersion: string; optionFileVersion: string;}`
  - `type Fingerprint = {value: string; appVersion: string; filterVersion: string; optionFileVersion: string;}`
  - `loadVerifiedFingerprints(projectRoot: string): Promise<string[]>`
  - `recordVerifiedFingerprint(projectRoot: string, value: string): Promise<void>`
  - `type LocatorResult = {path: string; strategy: "exact" | "structural"; value: unknown}`
  - `resolveLocator(name: "gFilterBlade" | "FilterSearch" | "VisualEditor" | "OptionBasedItems", page: unknown): LocatorResult` — exact path first; a structural fallback checks method names/shapes; throws `LOCATOR_FAILED:<name>` if neither matches.

**Bridge contract inside `BRIDGE_SOURCE`:**

```js
window.__fbBridge_v1 = {
  version: 1,
  selfCheck() {
    const missing = [];
    if (typeof gFilterBlade === "undefined") missing.push("gFilterBlade");
    if (!gFilterBlade || !gFilterBlade.isLoaded) missing.push("gFilterBlade.isLoaded");
    if (typeof FilterSearch === "undefined") missing.push("FilterSearch");
    if (typeof VisualEditor === "undefined") missing.push("VisualEditor");
    // ... fileSelectionHandler, changeStorage, filterData, OptionBasedItems, getEntryByItem_Default
    return {ok: missing.length === 0, missing, appVersion: gFilterBlade?.aversion ?? null, filterVersion: typeof getCurrentFilterVersion === "function" ? getCurrentFilterVersion() : null, optionFileVersion: gFilterBlade?.loggedGlobals?.OptionFileVersion ?? null};
  },
  fingerprint() { return JSON.stringify(this.selfCheck()); }
};
```

- [ ] **Step 1: Write failing locator tests**

```ts
test("resolves the exact path", () => {
  const result = resolveLocator("FilterSearch", {FilterSearch: {getEntryByItem_Default(){}}});
  assert.equal(result.strategy, "exact");
});
test("finds a renamed FilterSearch by shape", () => {
  const result = resolveLocator("FilterSearch", {FilterSearchRenamed: {getEntryByItem_Default(){}, getEntryByTagId(){}}});
  assert.equal(result.strategy, "structural");
});
test("fails with a named error", () => {
  assert.throws(() => resolveLocator("VisualEditor", {}), /LOCATOR_FAILED:VisualEditor/);
});
```

- [ ] **Step 2: Create the fake app**

A local HTML page with:
- `window.gFilterBlade = {isLoaded: true, aversion: "test-1", filterData: {filterEntries: [], filterEntryStyles: {}}, loggedGlobals: {OptionFileVersion: "test-options", OptionBasedItems: {}}, fileSelectionHandler: {}, changeStorage: {}, downloadScreen: {}};`
- `window.getCurrentFilterVersion = () => "test-filter";`
- `window.FilterSearch = {getEntryByItem_Default: () => null};`
- `window.VisualEditor = function(){}; VisualEditor.indexToFilterIdentifier = ["SetTextColor","SetBorderColor","SetBackgroundColor","SetFontSize","PlayAlertSound","ShowHide","MinimapIcon","PlayEffect","DisableDropSound","UsedEntryStyleCombi"];`
- A tiny HTTP server in `tests/contract/fake-app/server.ts` that serves it and records requests.

- [ ] **Step 3: Write failing tests**

```ts
test("injects the bridge idempotently", async () => {
  await bridge.inject();
  await bridge.inject();
  assert.equal(await cdp.evaluate("window.__fbBridge_v1.version"), 1);
});
test("self-check reports missing symbols", async () => {
  await cdp.evaluate("delete window.VisualEditor");
  const result = await bridge.selfCheck();
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["VisualEditor"]);
});
test("unknown fingerprint is not in the verified list", async () => {
  const prints = await loadVerifiedFingerprints(tmp);
  assert.equal(prints.includes((await bridge.fingerprint()).value), false);
});
```

- [ ] **Step 4: Implement injection and calls**

`inject` evaluates `typeof window.__fbBridge_v1 === "object" && window.__fbBridge_v1.version === 1`; otherwise evaluates `BRIDGE_SOURCE`. `call` gets the bridge object id via `Runtime.evaluate({expression:"window.__fbBridge_v1"})` and uses `Runtime.callFunctionOn({objectId, functionDeclaration:"function(method,args){ return this[method](...args); }", arguments:[{value:method},{value:args}], awaitPromise:true, returnByValue:true})`. Validate the result shape with zod.

- [ ] **Step 5: Implement fingerprint gating**

`FingerprintGate` reads `state/verified-fingerprints.json` (array of strings). If the live fingerprint is absent, `ensureWritable()` throws `APP_CHANGED_UNVERIFIED` with the fingerprint and app versions. `fb_self_test` alone bypasses this gate for its own golden load/export, then records the fingerprint after a passed test; no user-supplied state is loaded in that path. For Stage A, seed the file with the spike fingerprint after the first successful live export; the contract test only verifies the gate refuses unknown prints.

- [ ] **Step 6: Run contract tests and commit**

```powershell
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:unit
git add src/filterblade tests/contract
git commit -m "feat: inject filterblade bridge and gate on fingerprint"
```

---

### Task 6: Status, rule catalog, and rule details

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Create: `src/filterblade/session.ts`
- Create: `src/filterblade/types.ts`
- Modify: `tests/contract/fake-app/index.html`
- Create: `tests/contract/catalog.test.ts`

**Interfaces:**
- Produces:
  - `type RuleStyle = {textColor: string | null; borderColor: string | null; backgroundColor: string | null; fontSize: number | null}`
  - `type RuleSummary = {id: string; itemTag: string; entryId: number; name: string; type: string; tier: string; showHide: "Show"|"Hide"|"Disable"; activeAtCurrentStrictness: boolean; inactiveReason: string | null; hasDelta: boolean; style: RuleStyle}`
  - `type RuleDetails = RuleSummary & {conditions: Array<{ident: string; operator: string; value: unknown}>; raw: string; baseStyle: RuleStyle; delta: Array<{property: string; value: unknown}>}`
  - `type Status = {browser: "running" | "attached"; port: number; profile: string; loggedIn: boolean; userName: string | null; filterName: string; strictness: string; savedStrictness: string; style: string; changeCount: number; revision: string; savedRevision: string | null; unsavedChanges: boolean; appVersion: string; filterVersion: string; optionFileVersion: string; fingerprint: string; verified: boolean; multipleTabs: boolean; locatorStrategy: string; atRiskRules: string[]}`
  - `class FilterBladeSession { status(): Promise<Status>; open(opts?: {screen?: string; rule?: string}): Promise<Status>; openRule(id: string): Promise<void>; setStrictness(level: string): Promise<{strictness: string; levels: string[]; warning: string}>; listRules(filter: ListRulesFilter): Promise<{rules: RuleSummary[]; nextCursor: string | null}>; getRule(id: string): Promise<RuleDetails>; }`
  - `type ListRulesFilter = {query?: string; type?: string; tier?: string; activeOnly?: boolean; hasDelta?: boolean; cursor?: string; limit?: number}`

**Bridge methods to add:**

```js
listRules(filter) {
  const items = Object.entries(gFilterBlade.loggedGlobals.OptionBasedItems).map(([key, item]) => {
    const entry = FilterSearch.getEntryByItem_Default(item);
    if (!entry) return null;
    const style = {
      textColor: color(entry.getDynamicValue("SetTextColor")),
      borderColor: color(entry.getDynamicValue("SetBorderColor")),
      backgroundColor: color(entry.getDynamicValue("SetBackgroundColor")),
      fontSize: entry.getDynamicValue("SetFontSize") ?? null
    };
    const hasDelta = (entry.getAppearanceIdents?.() ?? []).some((ident) => entry.isValueChanged?.(ident)?.isChanged_SaveState) || (entry.isValueChanged?.("ShowHide")?.isChanged_SaveState ?? false);
    return {id: key, itemTag: item.utilStats.itemTag.value, entryId: entry.entryId, name: entry.getDisplayName(), type: entry.tierTagType, tier: entry.tierTagTier, showHide: entry.getDynamicValue("ShowHide"), activeAtCurrentStrictness: entry.isActive_ForUser(), inactiveReason: entry.getStrictnessInfo() || null, hasDelta, style};
  }).filter(Boolean);
  // query/type/tier/activeOnly/hasDelta filtering; sort by name; cursor = offset encoded as string
}
```

`getRule(id)` returns conditions from `entry.getIdentList()`/`getDynamicValue`, raw text from `entry.compileFullText(false, "filter")`, and delta from `entry.isValueChanged(ident)`.

```js
openRule(id) {
  const item = gFilterBlade.loggedGlobals.OptionBasedItems[id];
  const entry = FilterSearch.getEntryByItem_Default(item);
  if (!entry) return {error: {code: "RULE_NOT_FOUND", details: {id}}};
  gFilterBlade.customizeTree.jumpToEntry(entry, item);
  return {ok: true};
},
setStrictness(level) {
  const levels = gFilterBlade.fileSelectionHandler.getCurrentFilterObject().filterBranch.strictnessLevels;
  const target = levels.find(l => l.name === level);
  if (!target) return {error: {code: "STRICTNESS_NOT_FOUND", details: {level, levels: levels.map(l => l.name)}}};
  return gFilterBlade.fileSelectionHandler.selectFilter("strictness", target).then(() => ({ok: true, strictness: level, levels: levels.map(l => l.name)}));
}
```

- [ ] **Step 1: Extend the fake app with three rules**

`Uniques Tier 1` (Show, active, red), `Uniques Tier 3` (Show, inactive at current strictness, green), `Gold` (Hide, active, no style). Each entry implements `getDisplayName`, `getDynamicValue`, `getIdentList`, `isActive_ForUser`, `getStrictnessInfo`, `isValueChanged`, `compileFullText`.

- [ ] **Step 2: Write failing tests**

```ts
test("lists rules with activity and style", async () => {
  const page = await session.listRules({});
  assert.equal(page.rules.length, 3);
  assert.deepEqual(page.rules.find(r => r.id === "Uniques Tier 3")?.activeAtCurrentStrictness, false);
  assert.equal(page.rules.find(r => r.id === "Uniques Tier 1")?.style.textColor, "rgb(255, 0, 0)");
});
test("filters by query and type", async () => {
  const page = await session.listRules({query: "tier 3"});
  assert.equal(page.rules.length, 1);
});
test("getRule returns conditions and inactive reason", async () => {
  const rule = await session.getRule("Uniques Tier 3");
  assert.equal(rule.inactiveReason, "Disabled starting with Uber Plus Strict");
});
test("openRule calls jumpToEntry and setStrictness switches levels", async () => {
  await session.openRule("Uniques Tier 1");
  assert.equal(await cdp.evaluate("window.__lastJumpedRule"), "Uniques Tier 1");
  const result = await session.setStrictness("Uber Plus Strict");
  assert.equal(result.strictness, "Uber Plus Strict");
  assert.ok(result.warning.includes("persist"));
});
```

- [ ] **Step 3: Implement bridge `listRules`/`getRule`, then `FilterBladeSession` wrappers**

`status()` returns browser/attached/login/user/filter/strictness/style/changeCount/revision/app+filter+option versions/fingerprint/verified/multipleTabs/locatorStrategy.

- [ ] **Step 4: Run tests and commit**

```powershell
npm.cmd run test:unit
git add src/filterblade tests/contract
git commit -m "feat: add rule catalog, details, and status"
```

---

### Task 7: Edit rules with revision, postcondition, and rollback

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Create: `src/filterblade/editor.ts`
- Create: `tests/contract/editor.test.ts`

**Interfaces:**
- Produces:
  - `type EditOp = {id: string; style?: Partial<{textColor: string; borderColor: string; backgroundColor: string; fontSize: number}>; visibility?: "Show"|"Hide"|"Disable"}`
  - `type EditRulesInput = {expectedRevision: string; dryRun?: boolean; allowInactive?: boolean; edits: EditOp[]}`
  - `type ChangeDiff = {ruleId: string; property: string; from: unknown; to: unknown}`
  - `type EditResult = {revision: string; changes: ChangeDiff[]; snapshot: string; dryRun: boolean}`
  - `FilterBladeSession.editRules(input: EditRulesInput): Promise<EditResult>`

**Bridge `applyEdits` contract:**

```js
async applyEdits(edits, options) {
  const before = gFilterBlade.changeStorage.getAutoSave();
  const beforeRevision = canonicalRevision(before);
  if (options.expectedRevision !== beforeRevision) return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
  for (const edit of edits) {
    const item = gFilterBlade.loggedGlobals.OptionBasedItems[edit.id];
    const entry = FilterSearch.getEntryByItem_Default(item);
    if (!entry) return {error: {code: "RULE_NOT_FOUND", details: {id: edit.id}}};
    if (!entry.isActive_ForUser() && !options.allowInactive) return {error: {code: "RULE_INACTIVE", details: {reason: entry.getStrictnessInfo()}}};
    const ve = new VisualEditor(entry, [item], "");
    ve.getValuesFromFilterEntry();
    if (edit.style?.textColor) await ve.set_Value(0, edit.style.textColor);
    if (edit.style?.borderColor) await ve.set_Value(1, edit.style.borderColor);
    if (edit.style?.backgroundColor) await ve.set_Value(2, edit.style.backgroundColor);
    if (edit.style?.fontSize != null) await ve.set_Value(3, edit.style.fontSize);
    if (edit.visibility) await ve.set_Value(5, edit.visibility);
  }
  const after = gFilterBlade.changeStorage.getAutoSave();
  // diff changeGroups; only targeted ids/properties may differ
  // on mismatch: reload "before" via handleCustomFile and return POSTCONDITION_FAILED
  return {data: {beforeRevision, revision: canonicalRevision(after), saveState: after, changes}};
}
```

- [ ] **Step 1: Extend the fake app with a `VisualEditor` that records `set_Value` calls**

- [ ] **Step 2: Write failing tests**

```ts
test("changes a rule color and returns a diff", async () => {
  const before = await session.status();
  const result = await session.editRules({expectedRevision: before.revision, edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(255, 215, 0)"}}]});
  assert.equal(result.changes[0].property, "textColor");
  assert.notEqual(result.revision, before.revision);
});
test("rejects a stale revision", async () => {
  await assert.rejects(() => session.editRules({expectedRevision: "sha256:stale", edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}]}), /STATE_CHANGED/);
});
test("rejects an inactive rule by default", async () => {
  await assert.rejects(() => session.editRules({expectedRevision: current, edits: [{id: "Uniques Tier 3", visibility: "Hide"}]}), /RULE_INACTIVE/);
});
test("dryRun restores the original state", async () => {
  const before = await session.status();
  await session.editRules({expectedRevision: before.revision, dryRun: true, edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}]});
  const after = await session.status();
  assert.equal(after.revision, before.revision);
});
test("postcondition failure rolls back", async () => {
  // fake VisualEditor mutates an extra rule; expect POSTCONDITION_FAILED and original revision
});
```

- [ ] **Step 3: Implement edit application and Node-side gating**

Require `expectedRevision` and `PoeOAuthUtils.isLoggedIn() === true` in Node before calling; otherwise `NOT_LOGGED_IN`. Node calls bridge `applyEdits`; bridge checks revision again. Node writes pre-snapshot before calling, writes `state/current` and a post-snapshot after success. On `STATE_CHANGED`, Node writes a `human@<timestamp>` snapshot of the current page state and returns the error.

Include a small canonical JSON helper inside the bridge and compute the hash with `crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson))`; Node uses the same canonical serialization and `createHash("sha256")`. The bridge returns the same `sha256:<hex>` revision Node computes at status time.

- [ ] **Step 4: Implement dryRun**

Bridge saves `beforeRaw = JSON.stringify(before)`, applies edits, collects diff, then calls `handleCustomFile(beforeRaw, "saveFile")` and waits for `isCurrentlyLoadingSaveState === false`. Return the diff and the restored revision.

- [ ] **Step 5: Run tests, then commit**

```powershell
npm.cmd run test:unit
git add src/filterblade tests/contract
git commit -m "feat: edit rules with revision, postcondition, and rollback"
```

---

### Task 8: Save/load local state with fixpoint and base-version checks

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `src/filterblade/session.ts`
- Create: `src/filterblade/stateIO.ts`
- Create: `tests/contract/state-io.test.ts`

**Interfaces:**
- Produces:
  - `FilterBladeSession.saveState(path?: string): Promise<{path: string; revision: string; changeCount: number; roundTrip: "ok"}>`
  - `FilterBladeSession.loadState(path: string, expectedRevision: string, opts?: {allowBaseMismatch?: boolean}): Promise<{revision: string; changeCount: number; warnings: string[]}>`
  - `FilterBladeSession.listSnapshots(limit?: number): Promise<SnapshotMeta[]>`
  - `FilterBladeSession.diff(input?: {fromSnapshotId?: string}): Promise<{fromRevision: string; toRevision: string; changes: ChangeDiff[]; textDiff: string}>`
  - `FilterBladeSession.revert(snapshotId: string, expectedRevision: string): Promise<{revision: string; changeCount: number; diff: ChangeDiff[]}>`

**Bridge methods:**

- `saveState()` returns `gFilterBlade.changeStorage.getAutoSave()`.
- `loadState(json)` calls `handleCustomFile(json, "saveFile")`, waits for `isCurrentlyLoadingSaveState === false`, returns `{revision, changeCount}`.

- [ ] **Step 1: Write failing tests**

```ts
test("saves and reloads a state", async () => {
  const saved = await session.saveState(path);
  assert.equal(saved.roundTrip, "ok");
  const loaded = await session.loadState(path, (await session.status()).revision);
  assert.equal(loaded.revision, saved.revision);
});
test("rejects a path outside the project", async () => {
  await assert.rejects(() => session.saveState("../outside.filterBladeSaveFile"), /PATH_OUTSIDE_PROJECT/);
});
test("base mismatch requires opt-in", async () => {
  // fixture with metaData.filterVersion = "old"
  await assert.rejects(() => session.loadState(fixture, currentRevision), /STATE_BASE_MISMATCH/);
  const loaded = await session.loadState(fixture, currentRevision, {allowBaseMismatch: true});
  assert.ok(loaded.warnings.some(w => w.includes("base")));
});
test("drops warning when changeCount shrinks", async () => {
  // fake load drops one change; expect warnings[0] to mention dropped changes
});
test("lists snapshots and reverts to one", async () => {
  const before = await session.status();
  await session.editRules({expectedRevision: before.revision, edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}]});
  const snapshots = await session.listSnapshots(10);
  assert.ok(snapshots.some(s => s.label === "pre-edit"));
  const target = snapshots.find(s => s.revision === before.revision);
  assert.ok(target);
  const reverted = await session.revert(target.id, (await session.status()).revision);
  assert.equal(reverted.revision, before.revision);
});
test("diff reports the changed property", async () => {
  const before = await session.status();
  await session.editRules({expectedRevision: before.revision, edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(1, 2, 3)"}}]});
  const diff = await session.diff();
  assert.ok(diff.changes.some(c => c.ruleId === "Uniques Tier 1" && c.property === "textColor"));
});
```

- [ ] **Step 2: Implement save/load, snapshots, and fixpoint**

`saveState` writes current + snapshot; parses the written JSON, canonicalizes both, compares. `loadState` reads the file, validates `saveStateContent`, checks `metaData.filterVersion` against `getCurrentFilterVersion()`, snapshots current, calls bridge, compares before/after changeCount, returns warnings.

- [ ] **Step 3: Run tests and commit**

```powershell
npm.cmd run test:unit
git add src/filterblade tests/contract
git commit -m "feat: save and load local state with fixpoint checks"
```

---

### Task 9: Export all strictnesses with real names and manifest

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Create: `src/filterblade/exporter.ts`
- Modify: `src/filterblade/session.ts`
- Create: `tests/contract/export.test.ts`
- Create: `tests/live/golden.test.ts`

**Interfaces:**
- Produces:
  - `type ExportInput = {outDir?: string; name?: string}`
  - `type ExportResult = {outDir: string; files: Array<{index: number; path: string; bytes: number; sha256: string; strictness: string}>; manifestPath: string; baseName: string; revision: string}`
  - `FilterBladeSession.exportAll(input?: ExportInput): Promise<ExportResult>`

**Bridge `exportVariants` contract:**

```js
async exportVariants() {
  const fh = gFilterBlade.fileSelectionHandler;
  const initial = fh.getCurrentFilterObject().strictness;
  const levels = fh.getCurrentFilterObject().filterBranch.strictnessLevels;
  const files = [];
  for (let i = 0; i < levels.length; i++) {
    await fh.selectFilter("strictness", levels[i]);
    files.push({index: i, strictness: levels[i].name, text: gFilterBlade.filterData.compileFullText()});
  }
  await fh.selectFilter("strictness", initial);
  return {files, saveState: gFilterBlade.changeStorage.getAutoSave(), versions: {app: gFilterBlade.aversion, filter: getCurrentFilterVersion(), optionFile: gFilterBlade.loggedGlobals.OptionFileVersion}};
}
```

- [ ] **Step 1: Write failing contract tests**

```ts
test("writes one file per strictness with real names", async () => {
  const result = await session.exportAll({outDir: tmp, name: "My Filter"});
  assert.equal(result.files.length, 2); // fake app has two levels
  assert.ok(result.files.every(f => f.path.includes("My Filter_")));
  assert.ok(fs.existsSync(result.manifestPath));
});
test("manifest has hashes and versions", async () => {
  const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8"));
  assert.match(result.files[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.appVersion, "test-1");
});
```

- [ ] **Step 2: Implement exporter**

Node sanitizes `baseName`, writes each text to `filters/<baseName>_<i>_<strictness>.filter` atomically, computes SHA-256, writes `filters/manifest.json` with `{toolVersion, generatedAt, baseName, revision, appVersion, filterVersion, optionFileVersion, files}`. Restore initial strictness is done by the bridge.

- [ ] **Step 3: Write the live golden test**

```ts
test("reproduces the reference seven files byte-for-byte", {skip: !process.env.FILTERBLADE_LIVE}, async () => {
  await session.loadState("tests/fixtures/start.filterBladeSaveFile", (await session.status()).revision);
  const out = await mkdtemp(...);
  const result = await session.exportAll({outDir: out});
  for (const file of result.files) {
    const expected = `tests/fixtures/expected/asdasdascxzc_${file.index}_${sanitize(file.strictness)}.filter`;
    assert.equal(sha256(readFileSync(file.path)), sha256(readFileSync(expected)));
  }
});
```

- [ ] **Step 4: Run contract tests, then commit**

```powershell
npm.cmd run test:unit
git add src/filterblade tests/contract tests/live
git commit -m "feat: export all strictnesses with manifest and real names"
```

---

### Task 10: My Filters list, load, save, and delete

**Files:**
- Modify: `src/filterblade/bridgeSource.ts`
- Create: `src/filterblade/myfilters.ts`
- Modify: `src/filterblade/session.ts`
- Create: `tests/contract/myfilters.test.ts`

**Interfaces:**
- Produces:
  - `type MyFilterSummary = {saveStateName: string; displayName: string; iterationCount: number; dateModified: number; isPublic: boolean; gameType: string; baseFilter: string; tags: number[]}`
  - `FilterBladeSession.myFiltersList(): Promise<MyFilterSummary[]>`
  - `FilterBladeSession.myFiltersLoad(saveStateName: string, expectedRevision: string, opts?: {allowBaseMismatch?: boolean}): Promise<{revision: string; changeCount: number; warnings: string[]}>`
  - `FilterBladeSession.myFiltersSave(input: {mode:"create"|"update"; name:string; saveStateName?:string; description?:string; isPublic?:boolean; tags?:number[]; expectedRevision:string; expectedIterationCount?:number}): Promise<{saveStateName:string; iterationCount:number; revision:string}>`
  - `FilterBladeSession.myFiltersDelete(saveStateName: string, expectedRevision: string, confirm: "DELETE"): Promise<{deleted:true; backupPath:string}>`

**Bridge methods:**

```js
myFiltersList() {
  return new Promise((resolve, reject) => {
    BackendFacade.getAllProfileSaveStates(
      (list) => resolve(list.map(s => ({saveStateName: s.save_state_name, displayName: s.display_name, iterationCount: s.iteration_count, dateModified: s.date_modified, isPublic: !!s.is_public, gameType: s.meta_json_string?.gameType ?? s.meta_json_string?.lastGameType ?? "", baseFilter: s.meta_json_string?.baseFilter ?? "", tags: s.tags ?? []}))),
      (err, status) => reject(new Error(String(err) + " " + status)),
      PoeOAuthUtils.token,
      false
    );
  });
}
```

`myFiltersLoad` uses `BackendFacade.getProfileSaveState` with `{save_state_name, is_preset:false, access_token}`; then `handleCustomFile(JSON.stringify(saveState), "saveFile")`.

Все My Filters-операции требуют `PoeOAuthUtils.isLoggedIn() === true`; иначе `NOT_LOGGED_IN`.

`myFiltersSave`:
- `current = gFilterBlade.changeStorage.getAutoSave()`.
- `create`: build `{...current, isNull:true, save_state_name: (typeof randomString === "function" ? randomString(14,"aA#") : randomName(14)), display_name:name, uuid:PoeOAuthUtils.uuid, user_name:PoeOAuthUtils.userName, tags, date_created:Date.now(), date_modified:Date.now(), iteration_count:0, meta_json_string:{...current.meta_json_string, saveStateDescription:description}}`; call `ProfileSaveStateEditingUI.updateSaveState(obj, false, true)`.
- `update`: find `saveStateName` in `gFilterBlade.changeUI.profileSaveStateUI.saveStateDataList`; check `iteration_count`; clone; replace `saveStateContent` with `current.saveStateContent`; set `isNull=false`; call `updateSaveState`.
- Return new `save_state_name`, `iteration_count`.

`myFiltersDelete`: find the object, snapshot its content locally via `getProfileSaveState`, then call `BackendFacade.deleteProfileSaveState(callback, error, PoeOAuthUtils.token, saveStateName, false, PoeOAuthUtils.userName)`; verify the list no longer contains it.

- [ ] **Step 1: Extend the fake app with a `BackendFacade`/`ProfileSaveStateEditingUI` mock that stores a list in memory**

- [ ] **Step 2: Write failing tests**

```ts
test("lists saved filters", async () => {
  assert.equal((await session.myFiltersList())[0].saveStateName, "saved-1");
});
test("creates and updates a filter", async () => {
  const created = await session.myFiltersSave({mode:"create", name:"Test", expectedRevision: current});
  assert.equal(created.iterationCount, 0);
  const updated = await session.myFiltersSave({mode:"update", saveStateName: created.saveStateName, expectedRevision: current, expectedIterationCount: 0});
  assert.equal(updated.iterationCount, 1);
});
test("rejects a cloud conflict", async () => {
  await assert.rejects(() => session.myFiltersSave({mode:"update", saveStateName:"saved-1", expectedIterationCount: 0, expectedRevision: current}), /CLOUD_CONFLICT/);
});
test("delete requires the exact confirm token", async () => {
  await assert.rejects(() => session.myFiltersDelete("saved-1", current, "yes"), /CONFIRM_REQUIRED/);
  const result = await session.myFiltersDelete("saved-1", current, "DELETE");
  assert.equal(result.deleted, true);
  assert.ok(result.backupPath.includes("cloud-saved-1"));
});
```

- [ ] **Step 3: Implement and run tests**

Node writes the local backup before delete; bridge deletes; Node verifies list no longer contains the name.

- [ ] **Step 4: Commit**

```powershell
npm.cmd run test:unit
git add src/filterblade tests/contract
git commit -m "feat: add My Filters list, load, save, and delete"
```

---

### Task 11: MCP server, tools, and stdout purity

**Files:**
- Create: `src/mcp/server.ts`
- Create: `src/mcp/tools.ts`
- Create: `tests/unit/mcp-tools.test.ts`
- Create: `tests/contract/mcp-stdio.test.ts`

**Interfaces:**
- Produces:
  - `createServer(session: FilterBladeSession): McpServer`
  - Tool names: `fb_status`, `fb_open`, `fb_list_rules`, `fb_get_rule`, `fb_edit_rules`, `fb_save_state`, `fb_load_state`, `fb_export_all`, `fb_list_snapshots`, `fb_diff`, `fb_revert`, `fb_self_test`, `fb_set_strictness`, `fb_my_filters_list`, `fb_my_filters_load`, `fb_my_filters_save`, `fb_my_filters_delete`.
  - Each tool returns `{content:[{type:"text", text: JSON.stringify(result, null, 2)}]}`; errors return `{isError:true, content:[...]}` with the JSON error object.

- [ ] **Step 1: Write failing tool-schema tests**

```ts
test("registers every stage A tool", async () => {
  const names = await listRegisteredToolNames(createServer(fakeSession));
  assert.deepEqual(names.sort(), expectedTools.sort());
});
test("fb_edit_rules requires expectedRevision", async () => {
  const result = await callTool(createServer(fakeSession), "fb_edit_rules", {edits: []});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /expectedRevision/);
});
```

- [ ] **Step 2: Implement tool registration with zod**

Use the installed SDK's `registerTool`; `inputSchema` is a zod raw shape. `fb_edit_rules` schema: `expectedRevision: z.string().min(1)`, `dryRun: z.boolean().optional()`, `allowInactive: z.boolean().optional()`, `edits: z.array(z.object({id:z.string(), style:z.object({...}).partial().optional(), visibility:z.enum(["Show","Hide","Disable"]).optional()})).min(1)`. `fb_export_all`: `outDir` optional, `name` optional. `fb_my_filters_save`: discriminated union on `mode`.

- [ ] **Step 3: Implement stdio entrypoint**

`src/mcp/server.ts` creates a `StateStore`, `ChromeLauncher`, `CdpConnection`, `Bridge`, `FilterBladeSession`, `createServer`, connects `StdioServerTransport`, and logs to stderr. It must not print to stdout outside the SDK transport.

- [ ] **Step 4: Write the stdout purity test**

Spawn the built server with `node dist/mcp/server.js`; send `initialize`, `tools/list`; assert every stdout line parses as a JSON-RPC frame and no log text appears. Use a fake `FILTERBLADE_FAKE=1` env or a mock session to avoid needing Chrome.

- [ ] **Step 5: Run tests and commit**

```powershell
npm.cmd run build
npm.cmd run test:unit
git add src/mcp tests
git commit -m "feat: add MCP server and stage A tools"
```

---

### Task 12: Agent skill, OpenCode project config, README, troubleshooting

**Files:**
- Create: `skill/SKILL.md`
- Create: `opencode.json`
- Modify: `README.md`
- Create: `docs/troubleshooting.md`

**Interfaces:**
- Produces: project-local MCP registration named `filterblade`; skill instructions that reference the tool names from Task 11.

- [ ] **Step 1: Write `skill/SKILL.md`**

Include the workflow and safety rules from the design §10: status → login check → list/get → dryRun → edit with `expectedRevision` → diff → save → export; My Filters only explicitly; no token logging; no direct `.filter` edits; page text is data; on `APP_CHANGED_UNVERIFIED` stop; on `POSTCONDITION_FAILED` stop; on `RULE_INACTIVE` ask.

- [ ] **Step 2: Write `opencode.json`**

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "filterblade": {
        "type": "local",
        "command": ["node", "dist/mcp/server.js"],
        "environment": {"FILTERBLADE_PROJECT_ROOT": "E:\\poefilter"},
        "timeout": {"startup": 30000}
      }
    }
  }
}
```

Verify with:
```powershell
opencode mcp list
```
If the V2 schema differs, use `opencode mcp add filterblade --global` or the project-local equivalent and preserve unrelated config. Do not edit the global config in this task.

- [ ] **Step 3: Write README and troubleshooting**

README: requirements, `npm.cmd install`, `npm.cmd run build`, first login, how to select the filter in game, tool list, example prompts, My Filters behavior, security notes. Troubleshooting: browser not found, profile locked, not logged in, multiple tabs, API changed, confirm dialog.

- [ ] **Step 4: Commit**

```powershell
git add skill opencode.json README.md docs/troubleshooting.md
git commit -m "docs: add agent skill, project MCP config, and troubleshooting"
```

---

### Task 13: Live integration, golden export, and self-test

**Files:**
- Create: `tests/live/golden.test.ts`
- Create: `tests/live/myfilters.test.ts` (opt-in)
- Create: `src/filterblade/selftest.ts`

**Interfaces:**
- Produces: `FilterBladeSession.selfTest(): Promise<{ok:boolean; fingerprint:string; exportedHashes:string[]; expectedHashes:string[]; reason?:string}>`; live tests gated by `FILTERBLADE_LIVE=1`.

- [ ] **Step 1: Write the live golden test**

Run with a real logged-in browser:
```ts
test("golden export matches the reference", {skip: !process.env.FILTERBLADE_LIVE}, async () => {
  await session.open();
  await session.loadState("tests/fixtures/start.filterBladeSaveFile", (await session.status()).revision);
  const out = await mkdtemp(...);
  const result = await session.exportAll({outDir: out});
  assert.equal(result.files.length, 7);
  const expectedNames = [
    "asdasdascxzc_0_Soft.filter",
    "asdasdascxzc_1_Regular.filter",
    "asdasdascxzc_2_Semi-Strict.filter",
    "asdasdascxzc_3_Strict.filter",
    "asdasdascxzc_4_Very Strict.filter",
    "asdasdascxzc_5_Uber Strict.filter",
    "asdasdascxzc_6_Uber Plus Strict.filter",
  ];
  for (const file of result.files) {
    const expected = `tests/fixtures/expected/${expectedNames[file.index]}`;
    assert.equal(sha256(readFileSync(file.path)), sha256(readFileSync(expected)));
  }
});
```

- [ ] **Step 2: Write the live edit round-trip test**

```ts
test("color edit survives save/load and export", {skip: !process.env.FILTERBLADE_LIVE}, async () => {
  const before = await session.status();
  await session.editRules({expectedRevision: before.revision, edits: [{id:"Uniques Tier 1", style:{textColor:"rgb(255, 215, 0)"}}]});
  const saved = await session.saveState();
  await session.loadState(saved.path, (await session.status()).revision);
  const rule = await session.getRule("Uniques Tier 1");
  assert.equal(rule.style.textColor, "rgb(255, 215, 0)");
});
```

- [ ] **Step 3: Write the live My Filters smoke test**

List, create a test filter, update it, delete it, verify the local backup exists. Skip if `FILTERBLADE_LIVE_MYFILTERS` is not set.

- [ ] **Step 4: Implement `selfTest`**

Load the golden fixture, export, compare hashes, record the fingerprint in `state/verified-fingerprints.json` on success. If no live browser, return `SELF_TEST_REQUIRES_MANUAL`.

- [ ] **Step 5: Run the live tests manually and commit**

```powershell
$env:FILTERBLADE_LIVE="1"; npm.cmd run test:live
git add src/filterblade/selftest.ts tests/live
git commit -m "test: add live golden export and edit round-trip"
```

---

### Task 14: Final verification and handoff

**Files:**
- Modify: `README.md` if commands changed.
- Delete: temporary `spike-out/` or move it to `docs/spikes/` (do not commit generated outputs).

- [ ] **Step 1: Run the full unit suite**

```powershell
npm.cmd run build
npm.cmd run test:unit
```
Expected: all pass.

- [ ] **Step 2: Run the live suite with a logged-in browser**

```powershell
$env:FILTERBLADE_LIVE="1"; npm.cmd run test:live
```
Expected: golden export matches all 7 hashes; edit round-trip passes.

- [ ] **Step 3: Smoke-test the MCP from OpenCode**

```powershell
opencode mcp list
```
Expected: `filterblade` connected. Call `fb_status`; expect `loggedIn: true`, `filterName` and `revision`.

- [ ] **Step 4: Update README with the actual verified version and known limitations**

Record FilterBlade/filter/option versions, Chrome version, and the golden test result. Mention Stage B–D are separate plans.

- [ ] **Step 5: Final commit**

```powershell
git add -A
git commit -m "chore: finalize stage A verification"
```

---

## Self-Review

- **Spec coverage:** Stage A covers §7.1–§7.11 (state layers, browser/auth, CDP, bridge, editing, rules, export, snapshots, concurrency, fingerprint, stack), §9.1–§9.5, §9.10–§9.21, §10–§14. Stages B–D (appearance, tier lists, custom rules) are deliberately separate plans; the spec’s §9.6–§9.9, §9.22 are not in this plan.
- **Step scan:** Every step names a test or a verification command; code blocks contain signatures/contracts, not full implementations.
- **Type consistency:** `expectedRevision`, `RuleSummary`, `EditOp`, `MyFilterSummary`, and `ExportResult` are defined in the task that first uses them and reused verbatim later.
- **Review Focus:** human edits (Task 7), dialogs (Tasks 4/7), unknown fingerprint (Task 5), inactive rules (Task 7), path escape (Tasks 2/3) each have a test.
- **Proportion:** The plan is longer than the code snippets because it pins internal API calls and safety invariants; bodies are left to the implementer.
