import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readdir, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {exportVariants, type VariantSource} from "../../src/filterblade/exporter.js";

function source(index: number, strictness: string): VariantSource {
  return {
    files: [{index, strictness, text: "Show\n"}],
    saveState: {saveStateContent: JSON.stringify({filterName: "Safe Name"})},
    versions: {app: null, filter: null, optionFile: null},
  };
}

test("export sanitizes page-controlled strictness names", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-export-safe-"));
  try {
    const result = await exportVariants(root, source(0, "../../escape"), {outDir: "filters"});
    const outDir = path.join(root, "filters");
    const file = result.files[0];
    assert.ok(file);
    assert.equal(path.dirname(file.path), outDir);
    assert.ok(file.path.startsWith(outDir + path.sep));
    assert.equal(path.basename(file.path).includes(".."), false);
    assert.deepEqual((await readdir(outDir)).sort(), [path.basename(file.path), "manifest.json"].sort());
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("export falls back to the live branch name", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-export-branch-"));
  try {
    const input: VariantSource = {
      files: [{index: 0, strictness: "Soft", text: "Show\n"}],
      saveState: {saveStateContent: "{}"},
      branchName: "Softcore Semi-Strict",
      versions: {app: null, filter: null, optionFile: null},
    };
    const result = await exportVariants(root, input, {outDir: "filters"});
    assert.equal(result.baseName, "Softcore Semi-Strict");
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test("export rejects a non-integer index", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fb-export-index-"));
  try {
    await assert.rejects(() => exportVariants(root, source(1.5, "Soft"), {}), /EXPORT_INDEX_INVALID/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
