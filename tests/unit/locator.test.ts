import test from "node:test";
import assert from "node:assert/strict";
import {resolveLocator} from "../../src/filterblade/locator.js";

test("resolves the exact path", () => {
  const result = resolveLocator("FilterSearch", {FilterSearch: {getEntryByItem_Default() {}}});
  assert.equal(result.strategy, "exact");
});

test("finds a renamed FilterSearch by shape", () => {
  const result = resolveLocator("FilterSearch", {
    FilterSearchRenamed: {getEntryByItem_Default() {}, getEntryByTagId() {}},
  });
  assert.equal(result.strategy, "structural");
});

test("resolves OptionBasedItems through loggedGlobals", () => {
  const result = resolveLocator("OptionBasedItems", {
    gFilterBlade: {loggedGlobals: {OptionBasedItems: {A: {utilStats: {}}}}},
  });
  assert.equal(result.strategy, "exact");
});

test("fails with a named error", () => {
  assert.throws(() => resolveLocator("VisualEditor", {}), /LOCATOR_FAILED:VisualEditor/);
});
