import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  expectedGoldenHashes,
  compareGoldenFiles,
  goldenFixturesDir,
  isSaveState,
  sha256Hex,
} from "../../src/filterblade/selftest.js";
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

test("goldenFixturesDir falls back to the packaged fixtures", async () => {
  assert.equal(goldenFixturesDir(process.cwd()), path.resolve("tests", "fixtures"));
  const empty = await mkdtemp(path.join(os.tmpdir(), "fb-no-fixtures-"));
  try {
    const fallback = goldenFixturesDir(empty);
    assert.equal(path.basename(fallback), "fixtures");
    assert.notEqual(path.resolve(fallback), path.resolve(empty, "tests", "fixtures"));
  } finally {
    await rm(empty, {recursive: true, force: true});
  }
});
