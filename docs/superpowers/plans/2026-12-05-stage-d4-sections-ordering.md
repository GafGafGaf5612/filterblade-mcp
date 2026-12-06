# Stage D4 — Sections and Rule Ordering Implementation Plan

> **Status (2026-12-05): implemented and live-verified.** Section metadata is read-only by app design; no `fb_edit_section` tool was added. FilterBlade's own Structure screen states that its changes are not saved by the save/load system, and the 4100 change values in the loaded `the golden filter` save contain only `normal`, `tier`, `conditional`, and `dynamic` types — no comment/section change type exists. Rule placement across existing sections is persisted through `fb_edit_custom_rule.setTarget` / `setPriority`; a loaded cross-section move and restore passed. Bridge is `v50`, 35 tools.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make section editability explicit in the read model and prove that custom-rule movement/reordering across existing sections persists and restores atomically, without adding a session-only section mutation tool.

**Architecture:** `fb_list_sections` gains `capabilities: ["read"]` for sections and orphan comments. Rule placement stays in `fb_edit_custom_rule`: `setTarget` writes the `Target` conditional change, `setPriority` writes `ConditionalEntryPriorityIndex`; metadata dry runs are non-mutating so they leave the revision unchanged. No `fb_edit_section` tool is added because no section metadata write path survives save/load. Bridge becomes `v50`, global `__fbBridge_v50`; tool count stays 35.

**Tech Stack:** TypeScript, Node test runner, Zod, CDP, FilterBlade `FilterWaypoint`, `ConditionalChange`, `changeStorage.addAndApplyChange`.

**Spec:** `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`

## Global Constraints

- Every mutation requires `expectedRevision`; supports `dryRun`; writes a pre-snapshot; verifies a postcondition; restores on failure; journals the operation; holds the mutation lock.
- Section metadata (`rename`, section reorder, create, delete) is **not persistable** through `saveStateContent`; do not implement it, do not mutate comments, and return `SECTION_EDIT_UNSUPPORTED` only if a future app version exposes a persisted path. The Structure screen's own warning is the authority: changes there are session/download-only.
- Rule moves between existing sections use `fb_edit_custom_rule.setTarget`; rule order uses `fb_edit_custom_rule.setPriority`. Never hand-edit comment lines or waypoint objects.
- Tool count stays 35. Bump the bridge version for the `capabilities` output change.
- Live tests must restore the pre-test target/priority and leave no pending operation or test rule.

## Review Focus

- A section rename/section reorder attempt must not silently change only the current session; the API exposes sections as read-only.
- Moving a custom rule to another section must change both `targetWaypoint` and `targetSection`, and restoring the pre-edit snapshot must restore both.
- A failed or stale move must not leave a partial `Target` change or touch another rule.
- Orphan section comments must remain read-only and must not be treated as movable targets.
- The `capabilities` field is additive and must not break existing section consumers.

---

### Task 1: Section read capability

**Files:**
- Modify: `src/filterblade/types.ts`
- Modify: `src/filterblade/session.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/contract/custom-rules.test.ts`
- Modify: `tests/unit/session-custom-reads.test.ts`

**Interfaces:**
- `SectionSummary` gains `capabilities: Array<"read">`.
- `listSections()` returns the same section/orphan shape plus `capabilities: ["read"]`; the session schema preserves the field instead of stripping it.

- [x] **Step 1: Write the failing contract assertion**

In `tests/contract/custom-rules.test.ts`, add `capabilities: ["read"]` to the three expected section objects and to the expected orphan object.

- [x] **Step 2: Run the contract test to verify it fails**

Run: `$env:FILTERBLADE_CONTRACT="1"; node --import tsx --test --test-concurrency=1 tests/contract/custom-rules.test.ts`
Expected: FAIL because `capabilities` is missing.

- [x] **Step 3: Implement the additive field**

Add `capabilities: Array<"read">` to `SectionSummary` in `src/filterblade/types.ts` and to `sectionSummarySchema` in `src/filterblade/session.ts`. In `src/filterblade/bridgeSource.ts`, add `capabilities: ["read"]` to both mapped section and orphan objects. Bump `BRIDGE_VERSION` to `49` and `BRIDGE_GLOBAL` to `__fbBridge_v49` for the first pass; the non-mutating dry-run fix in Task 2 raises it to `v50`.

- [x] **Step 4: Run the contract test to verify it passes**

Run the same command. Expected: PASS. Update the unit fake section so `session.listSections()` keeps the field.

- [x] **Step 5: Commit**

```bash
git add src/filterblade/types.ts src/filterblade/session.ts src/filterblade/bridgeSource.ts tests/contract/custom-rules.test.ts tests/unit/session-custom-reads.test.ts
git commit -m "feat: mark section metadata read-only"
```

---

### Task 2: Live cross-section move and reorder acceptance

**Files:**
- Create: `tests/live/section-ordering.test.ts`
- Modify: `src/filterblade/bridgeSource.ts`
- Modify: `tests/live/custom-rule-edits.test.ts`

**Interfaces:**
- Consumes `session.listSections()`, `session.getCustomRule()`, `session.editCustomRule({op: "setTarget"})`, `session.status()`, `session.revert()`.
- Produces loaded live evidence that a custom rule can move to another existing section and be restored exactly. Metadata-only dry runs return the unchanged revision.

- [x] **Step 1: Write the failing live test**

Create a live test that:
1. Loads the page and bridge; if `saveLoaded` is false, returns after asserting the unloaded gate.
2. Picks the first loaded custom rule with a non-null `targetWaypoint`.
3. Picks a different section from `session.listSections()` whose `id !== rule.targetWaypoint`.
4. Runs `setTarget` with `dryRun: true`, asserts the revision is unchanged and the rule still has the old target.
5. Applies `setTarget`, asserts `changes[0].property === "target"` and the rule now reports the new `targetWaypoint` and matching `targetSection`.
6. Reverts to the pre-edit snapshot from the operation's `preSnapshotId` and asserts the original target and `pendingOperation === null`.
7. Restores the original target with `setTarget` if the snapshot path is unavailable.

- [x] **Step 2: Run the live test to verify it fails**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/section-ordering.test.ts`
Expected: FAIL until the test is complete and the page is loaded.

- [x] **Step 3: Make metadata dry runs non-mutating**

The live run showed that applying and restoring a `Target` change leaves `saveStateContent` identical but bumps save metadata, so the revision moves. Short-circuit metadata-only dry runs (`rename`, `setTarget`, `setPriority`) before applying: return the planned changes with `revision: beforeRevision` and `saveState: before`. Raise the bridge to `v50` / `__fbBridge_v50`. Normalize the live priority assertion with `Number(...)` because the read model allows `number | string`.

- [x] **Step 4: Run the live tests to verify they pass**

Run: `$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test --test-concurrency=1 tests/live/custom-rule-edits.test.ts tests/live/section-ordering.test.ts`
Expected: PASS for both, target restored, no pending operation.

- [x] **Step 5: Commit**

```bash
git add src/filterblade/bridgeSource.ts tests/live/section-ordering.test.ts tests/live/custom-rule-edits.test.ts
git commit -m "fix: expose section capabilities and dry-run metadata without mutation"
```

---

### Task 3: Documentation, verification, and D4 close

**Files:**
- Modify: `README.md`
- Modify: `skill/SKILL.md`
- Modify: `.opencode/skills/poe2-lootfilter/SKILL.md`
- Modify: `docs/live-acceptance-report.md`
- Modify: `docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md`
- Modify: `docs/superpowers/plans/2026-12-05-stage-d4-sections-ordering.md`

- [x] **Step 1: Update the docs**

Record that section metadata is read-only because FilterBlade does not persist Structure-screen changes; sections/orphans expose `capabilities: ["read"]`; rule moves/reorders use `fb_edit_custom_rule.setTarget` / `setPriority`; no `fb_edit_section` tool is added; the bridge is `v50`; tool count stays 35.

- [x] **Step 2: Run full verification**

```powershell
npm.cmd run build
npm.cmd run test:unit
$env:FILTERBLADE_CONTRACT="1"; npm.cmd run test:contract
$env:FILTERBLADE_LIVE="1"; $env:FILTERBLADE_CDP_PORT="<current port>"; node --import tsx --test tests/live/section-ordering.test.ts
```

- [x] **Step 3: Commit**

```bash
git add README.md skill/SKILL.md .opencode/skills/poe2-lootfilter/SKILL.md docs/live-acceptance-report.md docs/superpowers/specs/2026-12-01-stage-d-custom-rules-sections-tiers-design.md docs/superpowers/plans/2026-12-05-stage-d4-sections-ordering.md
git commit -m "docs: record d4 section read-only decision"
```

---

## Self-Review Checklist

- [x] Section metadata is not mutated anywhere; no comment lines or waypoint objects are edited.
- [x] Section and orphan reads expose `capabilities: ["read"]`.
- [x] A custom rule can move to another existing section and restore exactly.
- [x] No new MCP tool; tool count stays 35; bridge version and docs are current.
- [x] Live test leaves no test rule, no changed target/priority, and no pending operation.

## Verification (2026-12-05)

- Build clean; unit 109/109; contract 144/144.
- Loaded live: `custom-rule-edits` priority dry-run/apply/revert passed; `section-ordering` moved a
  custom rule to a different section, verified `targetWaypoint`/`targetSection`, reverted through
  the pre-edit snapshot, and left `pendingOperation === null`.
- The bridge is `v50`, global `__fbBridge_v50`; the server still registers 35 tools.
- No section metadata was mutated. The section/orphan capability field is `["read"]`.
