import test from "node:test";
import assert from "node:assert/strict";
import {exportBaseName, EMPTY_EXPORT_NAME} from "../../src/core/naming.js";

test("explicit name wins", () => {
  assert.equal(exportBaseName({name: "My Filter", displayName: "Untitled filter", filterName: "NeverSink"}), "My Filter");
});

test("ignores Untitled filter", () => {
  assert.equal(exportBaseName({displayName: "Untitled filter", filterName: "NeverSink"}), "NeverSink");
});

test("accepts an explicit Untitled filter name", () => {
  assert.equal(exportBaseName({name: "Untitled filter", displayName: "Other"}), "Untitled filter");
});

test("falls back to branch name", () => {
  assert.equal(exportBaseName({branchName: "Softcore Semi-Strict Normal"}), "Softcore Semi-Strict Normal");
});

test("sanitizes filesystem characters", () => {
  assert.equal(exportBaseName({name: 'A/B:C*D?E"F<G>H|I'}), "A_B_C_D_E_F_G_H_I");
});

test("collapses whitespace and trims", () => {
  assert.equal(exportBaseName({name: "  My   Filter  "}), "My Filter");
});

test("throws a named error when nothing usable remains", () => {
  assert.throws(() => exportBaseName({name: "???"}), (error: unknown) => error instanceof Error && error.message === EMPTY_EXPORT_NAME);
});
