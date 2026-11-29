import test from "node:test";
import assert from "node:assert/strict";
import {expectedGoldenHashes, compareGoldenFiles, isSaveState, sha256Hex} from "../../src/filterblade/selftest.js";
import type {ExportFile} from "../../src/filterblade/exporter.js";

function exportFile(index: number, sha256: string): ExportFile {
  return {index, path: `f${index}.filter`, bytes: 1, sha256, strictness: `level-${index}`};
}

test("compareGoldenFiles accepts matching hashes in index order", () => {
  const result = compareGoldenFiles(
    [exportFile(1, "b"), exportFile(0, "a")],
    ["a", "b"],
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.exportedHashes, ["a", "b"]);
});

test("compareGoldenFiles rejects a mismatch or a missing file", () => {
  assert.equal(compareGoldenFiles([exportFile(0, "a")], ["b"]).ok, false);
  assert.equal(compareGoldenFiles([exportFile(0, "a")], ["a", "b"]).ok, false);
});

test("isSaveState requires an object with string content", () => {
  assert.equal(isSaveState({saveStateContent: "{}"}), true);
  assert.equal(isSaveState(null), false);
  assert.equal(isSaveState({}), false);
  assert.equal(isSaveState({saveStateContent: 1}), false);
});

test("expectedGoldenHashes reads seven sha256 hashes", async () => {
  const hashes = await expectedGoldenHashes(process.cwd());
  assert.equal(hashes.length, 7);
  for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(sha256Hex("x").length, 64);
});
