import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const revision = `sha256:${"a".repeat(64)}`;

const summary = {
  entryId: "?CustomRuleA",
  name: "Rule A",
  kind: "custom",
  conditional: true,
  active: true,
  priority: 6000,
  section: "Gear",
  itemTag: "",
  type: "",
  tier: "",
  hasDelta: false,
  inactiveReason: null,
  capabilities: ["read"],
  showHide: "Show",
  style: {textColor: null, borderColor: null, backgroundColor: null, fontSize: null},
  styleCombo: null,
  sound: null,
  effect: null,
  minimap: null,
  disableDropSound: null,
  order: 1,
  frozen: false,
  builderName: "?CCustomRule",
  tierListGroup: 1000095,
  targetWaypoint: "c4.gear",
  targetSection: "Gear",
  conditionCount: 1,
};

const condition = {
  ident: "Class",
  lineIndex: 2,
  identIndex: 1,
  kind: "condition",
  operator: "==",
  value: ["Rare"],
};

test("custom-rule reads validate bridge payloads and keep condition indexes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-reads-"));
  try {
    const bridge = {
      async call<T>(method: string): Promise<T> {
        if (method === "listCustomRules") return {revision, rules: [summary]} as T;
        if (method === "getCustomRule") {
          return {...summary, revision, conditions: [condition], actions: [], raw: "Show"} as T;
        }
        if (method === "listSections") {
          return {
            revision,
            sections: [{id: "c4.gear", name: "Gear", shortName: "Gear", internalOrder: 2, entryId: "c4.gear", tags: ["Gear", "c4", "ge"], capabilities: ["read"]}],
            orphans: [],
          } as T;
        }
        throw new Error(`unexpected bridge method: ${method}`);
      },
    } as Bridge;
    const session = new FilterBladeSession(bridge, new StateStore(root));

    const list = await session.listCustomRules("Ring");
    assert.equal(list.rules[0]?.entryId, "?CustomRuleA");

    const detail = await session.getCustomRule("?CustomRuleA");
    assert.equal(detail.conditions[0]?.lineIndex, 2);
    assert.equal(detail.conditions[0]?.identIndex, 1);
    assert.equal(detail.conditions[0]?.kind, "condition");

    const sections = await session.listSections();
    assert.deepEqual(sections.sections[0]?.tags, ["Gear", "c4", "ge"]);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("custom-rule reads surface bridge error codes instead of returning them as data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-reads-"));
  try {
    const bridge = {
      async call<T>(): Promise<T> {
        return {error: {code: "CUSTOMIZER_NOT_LOADED", details: {saveLoaded: false}}} as T;
      },
    } as Bridge;
    const session = new FilterBladeSession(bridge, new StateStore(root));

    await assert.rejects(() => session.listCustomRules(), /CUSTOMIZER_NOT_LOADED/);
    await assert.rejects(() => session.getCustomRule("?CustomRuleA"), /CUSTOMIZER_NOT_LOADED/);
    await assert.rejects(() => session.listSections(), /CUSTOMIZER_NOT_LOADED/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("custom-rule reads reject malformed bridge payloads", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-reads-"));
  try {
    const bridge = {
      async call<T>(): Promise<T> {
        return {revision, rules: [{entryId: "?CustomRuleA"}]} as T;
      },
    } as Bridge;
    const session = new FilterBladeSession(bridge, new StateStore(root));
    await assert.rejects(() => session.listCustomRules(), /Invalid input|invalid_type/i);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
