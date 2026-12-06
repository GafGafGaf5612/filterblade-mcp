import test from "node:test";
import assert from "node:assert/strict";
import {parseCsv, toCsv} from "../../src/filterblade/csv.js";

test("parseCsv handles quotes, commas, and embedded newlines", () => {
  const rows = parseCsv('a,b\n"x, y","line 1\nline 2"\n"quote ""inside""",z\n');
  assert.deepEqual(rows, [
    ["a", "b"],
    ["x, y", "line 1\nline 2"],
    ['quote "inside"', "z"],
  ]);
});

test("toCsv round-trips through parseCsv", () => {
  const rows = [
    ["baseType", "tier", "locked"],
    ["Chaos Orb", "1", "true"],
    ['A "quoted" name', "2", "false"],
  ];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});
