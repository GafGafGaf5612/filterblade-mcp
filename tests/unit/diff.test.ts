import test from "node:test";
import assert from "node:assert/strict";
import {diffSaveStates, textDiffOfChanges} from "../../src/filterblade/diff.js";

function saveStateWith(changes: unknown[]): {saveStateContent: string} {
  return {
    saveStateContent: JSON.stringify({
      version: 1,
      changeGroups: [{groupChanges: changes}],
    }),
  };
}

function normalChange(rule: string, ident: string, value: unknown): unknown {
  return {
    changeType: "normal",
    changeValue: {
      identifier: {identifier: ident},
      newValue: value,
      items: [{utilStats: {cName: rule, itemTag: "uniques;t1"}}],
    },
  };
}

test("returns no changes for identical states", () => {
  const state = saveStateWith([normalChange("Uniques Tier 1", "SetTextColor", "rgb(1, 2, 3)")]);
  assert.deepEqual(diffSaveStates(state, state), []);
});

test("reports a changed property with a friendly name", () => {
  const before = saveStateWith([]);
  const after = saveStateWith([normalChange("Uniques Tier 1", "SetTextColor", "rgb(255, 215, 0)")]);
  assert.deepEqual(diffSaveStates(before, after), [
    {
      ruleId: "Uniques Tier 1",
      property: "textColor",
      identifier: "SetTextColor",
      from: null,
      to: "rgb(255, 215, 0)",
    },
  ]);
});

test("reports a removed change", () => {
  const before = saveStateWith([normalChange("Uniques Tier 1", "ShowHide", "Hide")]);
  const after = saveStateWith([]);
  assert.deepEqual(diffSaveStates(before, after), [
    {ruleId: "Uniques Tier 1", property: "visibility", identifier: "ShowHide", from: "Hide", to: null},
  ]);
});

test("reports appearance idents with friendly names", () => {
  const idents = [
    "PlayAlertSound",
    "PlayAlertSoundPositional",
    "CustomAlertSound",
    "CommunitySound",
    "MinimapIcon",
    "PlayEffect",
    "DisableDropSound",
    "UsedEntryStyleCombi",
  ];
  const after = saveStateWith(idents.map((ident) => normalChange("Uniques Tier 1", ident, true)));
  const changes = diffSaveStates(saveStateWith([]), after);
  assert.deepEqual(
    changes.map((change) => change.property),
    ["sound", "sound", "sound", "sound", "minimap", "effect", "disableDropSound", "styleCombo"],
  );
});

test("renders a short text diff", () => {
  const text = textDiffOfChanges([
    {ruleId: "Uniques Tier 1", property: "textColor", identifier: "SetTextColor", from: "rgb(1, 2, 3)", to: "rgb(4, 5, 6)"},
  ]);
  assert.match(text, /Uniques Tier 1/);
  assert.match(text, /textColor/);
});
