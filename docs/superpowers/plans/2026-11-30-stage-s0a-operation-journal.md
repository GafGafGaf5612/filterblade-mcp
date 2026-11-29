# S0a Operation Journal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `fb_edit_rules` recoverable and idempotent: every edit has a persistent operation record, a repeated idempotency key returns the first result, and an unfinished operation blocks new edits until it is reconciled.

**Architecture:** `OperationJournal` writes one JSON record per edit under `state/operations/` with prepared/applying/committed/rolled_back/failed/unknown phases. `FilterBladeSession.editRules` journals the pre-revision, snapshot, application, and post-revision. `fb_status` exposes the open operation and a recovery flag; `fb_recover_operation` resolves an unknown record after explicit confirmation.

**Tech Stack:** TypeScript, Node.js >= 22.14, zod, MCP SDK, atomic JSON files.

**Spec:** `docs/superpowers/specs/2026-11-29-filterblade-agent-design.md`, `docs/scibob-baza-gap-report.md`, and the Opus review in the S0/B1 consultation.

## Global Constraints

- Every edit still requires `expectedRevision`.
- This slice journals only `fb_edit_rules`. Load, revert, strictness, export, and My Filters mutations stay on the existing path until S0b.
- Do not change edit semantics: atomic batch, pre/post snapshots, rollback, postcondition checks, and fingerprint gates remain.
- Operation files contain ids, revisions, hashes, and results only; never full filter content or display names.
- File writes are atomic and tolerate a crash between phases.
- Read-only tools must keep working while an operation is unfinished.
- Open operations block new edits with `RECOVERY_REQUIRED` until reconciled.
- Tests must not depend on a specific live filter.

## Review Focus

- A crash after the pre-snapshot but before apply leaves the page at `preRevision`; the next start must reconcile it as rolled back, not replay the edit.
- A crash after apply but before the journal completion must not silently allow a second edit.
- Reusing an idempotency key with a different edit payload must fail, not return the first result.
- A dry-run record must restore the page and still be replay-safe.
- Status and recovery must work when the page revision is unknown or the bridge is temporarily unavailable.

---

### Task 1: OperationJournal core

**Files:**
- Create: `src/state/operationJournal.ts`
- Create: `tests/unit/operation-journal.test.ts`

**Interfaces:**
- `OperationPhase = "prepared" | "applying" | "committed" | "rolled_back" | "failed" | "unknown"`.
- `OperationRecord` fields:
  ```ts
  {
    opId: string;
    tool: string;
    requestHash: string;
    idempotencyKey: string | null;
    phase: OperationPhase;
    expectedRevision: string | null;
    preRevision: string;
    preSnapshotId: string | null;
    postRevision: string | null;
    result: unknown | null;
    error: string | null;
    startedAt: string;
    updatedAt: string;
  }
  ```
- `class OperationJournal`:
  ```ts
  constructor(projectRoot: string)
  begin(input: {tool: string; requestHash: string; idempotencyKey?: string | null; expectedRevision: string | null; preRevision: string}): Promise<{record: OperationRecord; cachedResult?: unknown}>
  attachSnapshot(opId: string, snapshotId: string): Promise<void>
  markApplying(opId: string): Promise<void>
  complete(opId: string, result: unknown, postRevision: string): Promise<OperationRecord>
  fail(opId: string, message: string): Promise<OperationRecord>
  listOpen(): Promise<OperationRecord[]>
  reconcile(currentRevision: string): Promise<OperationRecord[]>
  recover(opId: string, resolution: "rolled_back" | "committed"): Promise<OperationRecord>
  ```

- [ ] **Step 1: Write the failing unit tests**

Create `tests/unit/operation-journal.test.ts` using `mkdtemp` and a temporary project root. Cover:

```ts
const journal = new OperationJournal(root);
const first = await journal.begin({
  tool: "fb_edit_rules",
  requestHash: "req-1",
  idempotencyKey: "key-1",
  expectedRevision: "sha256:a",
  preRevision: "sha256:a",
});
assert.equal(first.record.phase, "prepared");
await journal.complete(first.record.opId, {ok: true}, "sha256:b");
assert.deepEqual(await journal.listOpen(), []);

const replay = await journal.begin({
  tool: "fb_edit_rules",
  requestHash: "req-1",
  idempotencyKey: "key-1",
  expectedRevision: "sha256:a",
  preRevision: "sha256:b",
});
assert.deepEqual(replay.cachedResult, {ok: true});

await assert.rejects(
  () => journal.begin({
    tool: "fb_edit_rules",
    requestHash: "req-2",
    idempotencyKey: "key-1",
    expectedRevision: "sha256:a",
    preRevision: "sha256:b",
  }),
  /IDEMPOTENCY_KEY_REUSED/,
);

const open = await journal.begin({
  tool: "fb_edit_rules",
  requestHash: "req-3",
  expectedRevision: "sha256:b",
  preRevision: "sha256:b",
});
await assert.rejects(
  () => journal.begin({
    tool: "fb_edit_rules",
    requestHash: "req-4",
    expectedRevision: "sha256:b",
    preRevision: "sha256:b",
  }),
  /RECOVERY_REQUIRED/,
);

await journal.reconcile("sha256:b");
assert.equal((await journal.listOpen()).length, 0);
```

Add a second test for `postRevision` reconciliation and `unknown` recovery:

```ts
const applied = await journal.begin({...});
await journal.markApplying(applied.record.opId);
await journal.complete(applied.record.opId, {ok: true}, "sha256:c");
const second = new OperationJournal(root);
await second.reconcile("sha256:c");
assert.equal((await second.listOpen()).length, 0);
```

Add a third test where `reconcile("sha256:other")` produces `unknown`, `listOpen()` still returns it, and `recover(opId, "rolled_back")` clears it.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --import tsx --test tests/unit/operation-journal.test.ts`

Expected: FAIL with `Cannot find module .../operationJournal.js`.

- [ ] **Step 3: Implement `OperationJournal`**

- Store files as `state/operations/<startedAt>-<opId>.json`.
- Use `randomUUID()` for `opId` and atomic temp-file rename for writes.
- `begin()` first calls `reconcile(input.preRevision)`.
  - If an idempotency key exists, compare `requestHash`; mismatch → `IDEMPOTENCY_KEY_REUSED`.
  - Terminal record with a non-null result → return `{record, cachedResult: result}`.
  - Any non-terminal record → `RECOVERY_REQUIRED: <opId>`.
  - Otherwise create `prepared` and return it.
- `reconcile(currentRevision)`:
  - `currentRevision === preRevision` → `rolled_back`;
  - else `postRevision != null && currentRevision === postRevision` → `committed`;
  - else → `unknown`.
- `recover(opId, resolution)` sets the terminal phase and updates `updatedAt`.
- Keep at most 200 operation files; prune oldest terminal records after completion.
- Malformed/truncated files are skipped by `listOpen`, not fatal.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test tests/unit/operation-journal.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/state/operationJournal.ts tests/unit/operation-journal.test.ts
git commit -m "feat: add persistent operation journal"
```

---

### Task 2: Journal the edit path

**Files:**
- Modify: `src/filterblade/session.ts`
- Modify: `src/filterblade/types.ts`
- Modify: `tests/contract/editor.test.ts`

**Interfaces:**
- `EditRulesInput` adds `idempotencyKey?: string`.
- `EditResult` adds `operationId: string`.
- `FilterBladeSession` adds:
  ```ts
  reconcileOperations(): Promise<{reconciled: OperationRecord[]; open: OperationRecord[]}>
  recoverOperation(opId: string, resolution: "rolled_back" | "committed", confirm: string): Promise<OperationRecord>
  ```
- `Status` adds:
  ```ts
  pendingOperation: {opId: string; tool: string; phase: OperationPhase; startedAt: string} | null;
  recoveryRequired: boolean;
  ```

- [ ] **Step 1: Write the failing contract test**

Add to `tests/contract/editor.test.ts`:

```ts
await t.test("an idempotency key replays the first edit result", async () => {
  const before = await session.status();
  const input = {
    expectedRevision: before.revision,
    idempotencyKey: "contract-key-1",
    edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(7, 8, 9)"}}],
  };
  const first = await session.editRules(input);
  assert.ok(first.operationId);
  const afterFirst = await session.status();
  const second = await session.editRules({
    ...input,
    expectedRevision: afterFirst.revision,
  });
  assert.equal(second.operationId, first.operationId);
  assert.equal(second.revision, first.revision);
  assert.equal((await session.status()).revision, afterFirst.revision);
});

await t.test("reusing a key with a different payload fails", async () => {
  const before = await session.status();
  await assert.rejects(
    () => session.editRules({
      expectedRevision: before.revision,
      idempotencyKey: "contract-key-1",
      edits: [{id: "Uniques Tier 1", style: {textColor: "rgb(9, 9, 9)"}}],
    }),
    /IDEMPOTENCY_KEY_REUSED/,
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/editor.test.ts`

Expected: FAIL because `idempotencyKey`/`operationId` do not exist.

- [ ] **Step 3: Integrate the journal into `editRulesInternal`**

- Add `private readonly operations: OperationJournal` initialized in the constructor.
- Before applying:
  - `const before = await this.getState();`
  - `const beforeRevision = revisionOf(before);`
  - `const requestHash = revisionOf({edits: input.edits, dryRun: !!input.dryRun, allowInactive: !!input.allowInactive});`
  - `const started = await this.operations.begin({tool: "fb_edit_rules", requestHash, idempotencyKey: input.idempotencyKey ?? null, expectedRevision: input.expectedRevision, preRevision: beforeRevision});`
  - if `started.cachedResult !== undefined`, return it as `EditResult`.
- Save the pre-snapshot, then `attachSnapshot`, then `markApplying`.
- On bridge error, `operations.fail(opId, message)` before throwing.
- On success, build `EditResult` with `operationId`, call `operations.complete(opId, result, result.revision)`, then return.
- If snapshot or journal writes fail, call `operations.fail` when possible and throw.
- `status()` calls `operations.listOpen()` and exposes the first open record plus `recoveryRequired`.
- `reconcileOperations()` uses the current page revision and `operations.reconcile`.
- `recoverOperation()` requires `confirm === "RECOVER"` and calls `operations.recover`.

- [ ] **Step 4: Run the contract test to verify it passes**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test tests/contract/editor.test.ts`

Expected: PASS.

- [ ] **Step 5: Run the full contract suite**

Run: `$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract`

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/filterblade/session.ts src/filterblade/types.ts tests/contract/editor.test.ts
git commit -m "feat: journal and replay edit operations"
```

---

### Task 3: Status and recovery tools

**Files:**
- Modify: `src/mcp/tools.ts`
- Modify: `src/mcp/server.ts`
- Modify: `tests/unit/mcp-tools.test.ts`

**Interfaces:**
- `fb_edit_rules` input adds `idempotencyKey: z.string().min(1).max(200).optional()`.
- New tool `fb_recover_operation`:
  ```ts
  {
    opId: string;
    resolution: "rolled_back" | "committed";
    confirm: "RECOVER";
  }
  ```
- Server startup calls `session.reconcileOperations()` after creating the session and logs open records.

- [ ] **Step 1: Write the failing tool tests**

Add `fb_recover_operation` to `expectedTools`. Add:

```ts
const given = await client.callTool({
  name: "fb_recover_operation",
  arguments: {opId: "op-1", resolution: "rolled_back", confirm: "RECOVER"},
});
assert.equal((given as {isError?: boolean}).isError, undefined);
assert.deepEqual(calls.find((call) => call.method === "recoverOperation")?.args, [
  "op-1",
  "rolled_back",
  "RECOVER",
]);

const blocked = await client.callTool({
  name: "fb_recover_operation",
  arguments: {opId: "op-1", resolution: "rolled_back", confirm: "NOPE"},
});
assert.equal((blocked as {isError?: boolean}).isError, true);
assert.match(firstText(blocked), /CONFIRM_REQUIRED/);
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tests/unit/mcp-tools.test.ts`

Expected: FAIL because the tool is not registered.

- [ ] **Step 3: Implement the tool and startup reconciliation**

- Register `fb_recover_operation` with the exact input schema and `readOnlyHint: false`.
- Forward to `session.recoverOperation(opId, resolution, confirm)`.
- Add `idempotencyKey` to the `fb_edit_rules` schema and pass it through.
- In `src/mcp/server.ts`, after `new FilterBladeSession(...)`, call:
  ```ts
  try {
    const recovery = await session.reconcileOperations();
    if (recovery.open.length > 0) {
      log(`RECOVERY_REQUIRED: ${recovery.open.map((operation) => operation.opId).join(", ")}`);
    }
  } catch (error) {
    log(`operation reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  ```
- Update the stdio tool-count assertion from 20 to 21.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test tests/unit/mcp-tools.test.ts`

Expected: PASS.

- [ ] **Step 5: Run build, unit, and contract**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
```

Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/mcp/tools.ts src/mcp/server.ts tests/unit/mcp-tools.test.ts tests/contract/mcp-stdio.test.ts
git commit -m "feat: expose operation recovery"
```

---

### Task 4: Live verification and documentation

**Files:**
- Create: `tests/live/operations.test.ts`
- Modify: `README.md`
- Modify: `skill/SKILL.md`
- Modify: `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/scibob-baza-gap-report.md`

- [ ] **Step 1: Write the live test**

Follow `tests/live/entries.test.ts`. Load the golden fixture with `{allowBaseMismatch: true}`. Run one dry-run edit with `idempotencyKey: "live-s0a-1"`, then repeat the same call with the returned revision. Assert:

```ts
assert.equal(second.operationId, first.operationId);
assert.equal(second.revision, first.revision);
const status = await session.status();
assert.equal(status.pendingOperation, null);
assert.equal(status.recoveryRequired, false);
```

- [ ] **Step 2: Run the live test**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="51187"; node --import tsx --test tests/live/operations.test.ts`

Expected: PASS.

- [ ] **Step 3: Document the operation model**

- README: add `idempotencyKey`, `fb_recover_operation`, `pendingOperation`, and `recoveryRequired`.
- Skill: explain that a timeout is retried with the same `idempotencyKey`; on `RECOVERY_REQUIRED`, stop and inspect `fb_status`, then use `fb_recover_operation` only after the user confirms the page state.
- Gap report: mark S0a journal/idempotency as implemented; note S0b async jobs and dry-run clone remain.
- Copy the skill with `Copy-Item`.

- [ ] **Step 4: Run the full verification**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="51187"; npm.cmd run test:live
```

Expected: build clean; all unit and contract tests pass; live tests pass except the existing opt-in My Filters skip.

- [ ] **Step 5: Commit**

```bash
git add tests/live/operations.test.ts README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/scibob-baza-gap-report.md
git commit -m "docs: document operation recovery"
```

---

## Self-Review

**Spec coverage:**
- Persistent operation record: Task 1.
- Pre/post revision and snapshot attachment: Task 1 and Task 2.
- Idempotent replay: Task 1 and Task 2.
- Open-operation blocking: Task 1 and Task 2.
- Status visibility: Task 2 and Task 3.
- Explicit recovery: Task 3.
- Live and docs: Task 4.

**Deferred to S0b/S0c:**
- Async load/export jobs.
- Journaling load, revert, strictness, export, and My Filters mutations.
- Dry-run on an isolated clone.
- Filter-bound cursors and other B1 minors.

**Type consistency:**
- `OperationRecord.result` is unknown in the journal and `EditResult` in the session cache.
- `preRevision`/`postRevision` always use the canonical `sha256:` revision.
- `fb_recover_operation` uses the same `"rolled_back" | "committed"` union as `OperationJournal.recover`.
