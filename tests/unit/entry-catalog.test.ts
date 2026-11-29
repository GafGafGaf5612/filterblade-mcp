import test from "node:test";
import assert from "node:assert/strict";
import {EntryCatalog} from "../../src/filterblade/entryCatalog.js";
import type {EntrySummary} from "../../src/filterblade/types.js";

const REVISION_1 = `sha256:${"1".repeat(64)}`;
const REVISION_2 = `sha256:${"2".repeat(64)}`;

function summary(entryId: string, name: string, kind: EntrySummary["kind"], extra: Partial<EntrySummary> = {}): EntrySummary {
  return {
    entryId,
    name,
    kind,
    conditional: kind === "custom" || kind === "tier",
    active: true,
    priority: null,
    section: null,
    itemTag: "",
    type: "",
    tier: "",
    hasDelta: false,
    inactiveReason: null,
    capabilities: kind === "catalog" || kind === "custom" || kind === "tier" ? ["sound"] : ["read"],
    showHide: "Show",
    style: {textColor: null, borderColor: null, backgroundColor: null, fontSize: null},
    styleCombo: null,
    sound: null,
    effect: null,
    minimap: null,
    disableDropSound: null,
    order: 0,
    ...extra,
  };
}

function fakeBridge() {
  let revision = REVISION_1;
  let listCalls = 0;
  const entries = [
    summary("entry-1", "Shared Name", "custom", {order: 0}),
    summary("entry-2", "Shared Name", "custom", {order: 1, sound: {ident: "PlayAlertSound", id: "6", volume: 154}}),
    summary("entry-3", "Solo", "catalog", {order: 2}),
  ];
  const bridge = {
    async call<T>(method: string, args: unknown[] = []): Promise<T> {
      if (method === "revision") return revision as T;
      if (method === "listEntries") {
        listCalls++;
        return {revision, entries} as T;
      }
      if (method === "getEntry") {
        const found = entries.find((entry) => entry.entryId === args[0]);
        return found
          ? ({...found, revision, conditions: [{ident: "Class", operator: "==", value: ["Rare"]}], raw: "Show"} as T)
          : ({error: {code: "ENTRY_NOT_FOUND"}} as T);
      }
      throw new Error(`unexpected bridge method: ${method}`);
    },
  };
  return {
    bridge,
    entries,
    get listCalls() {
      return listCalls;
    },
    setRevision(next: string) {
      revision = next;
    },
  };
}

test("EntryCatalog caches the catalog by revision", async () => {
  const fake = fakeBridge();
  const catalog = new EntryCatalog(fake.bridge);
  const first = await catalog.list({limit: 1});
  assert.equal(first.total, 3);
  assert.equal(first.entries.length, 1);
  assert.equal(fake.listCalls, 1);
  await catalog.list({limit: 1});
  assert.equal(fake.listCalls, 1);
  fake.setRevision(REVISION_2);
  const after = await catalog.list({limit: 1});
  assert.equal(after.revision, REVISION_2);
  assert.equal(fake.listCalls, 2);
});

test("EntryCatalog paginates and filters", async () => {
  const fake = fakeBridge();
  const catalog = new EntryCatalog(fake.bridge);
  const first = await catalog.list({limit: 1});
  assert.ok(first.nextCursor);
  const second = await catalog.list({limit: 1, cursor: first.nextCursor!});
  assert.equal(second.entries[0]?.entryId, "entry-2");
  const custom = await catalog.list({kind: "custom", limit: 10});
  assert.equal(custom.total, 2);
  const sound = await catalog.list({hasSound: true, limit: 10});
  assert.equal(sound.total, 1);
  assert.equal(sound.entries[0]?.entryId, "entry-2");
});

test("EntryCatalog rejects a cursor from another revision", async () => {
  const fake = fakeBridge();
  const catalog = new EntryCatalog(fake.bridge);
  const first = await catalog.list({limit: 1});
  fake.setRevision(REVISION_2);
  await assert.rejects(
    () => catalog.list({limit: 1, cursor: first.nextCursor!}),
    /CURSOR_STALE/,
  );
});

test("EntryCatalog resolves duplicate names without choosing one", async () => {
  const fake = fakeBridge();
  const catalog = new EntryCatalog(fake.bridge);
  const duplicates = await catalog.resolve("shared name");
  assert.equal(duplicates.ambiguous, true);
  assert.equal(duplicates.matches.length, 2);
  const unique = await catalog.resolve("Solo");
  assert.equal(unique.ambiguous, false);
  assert.equal(unique.matches[0]?.entryId, "entry-3");
});

test("EntryCatalog returns details and surfaces bridge errors", async () => {
  const fake = fakeBridge();
  const catalog = new EntryCatalog(fake.bridge);
  const details = await catalog.get("entry-1");
  assert.equal(details.entryId, "entry-1");
  assert.equal(details.conditions[0]?.ident, "Class");
  await assert.rejects(() => catalog.get("missing"), /ENTRY_NOT_FOUND/);
});
