import test from "node:test";
import assert from "node:assert/strict";
import {revisionOf, canonicalize} from "../../src/core/revision.js";

test("revision is stable across key order", () => {
  const a = {b: 2, a: 1, nested: {y: 2, x: 1}};
  const b = {nested: {x: 1, y: 2}, a: 1, b: 2};
  assert.equal(revisionOf(a), revisionOf(b));
  assert.match(revisionOf(a), /^sha256:[0-9a-f]{64}$/);
});

test("revision changes when a value changes", () => {
  assert.notEqual(revisionOf({a: 1}), revisionOf({a: 2}));
});

test("canonicalize preserves array order and drops undefined object members", () => {
  assert.equal(canonicalize({a: [2, 1], b: undefined}), '{"a":[2,1]}');
});
