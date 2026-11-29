import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  readSaveStateFile,
  writeSaveStateFile,
  saveStateFilterVersion,
  saveStateChangeCount,
} from "../../src/filterblade/stateIO.js";

function validState(): unknown {
  return {
    display_name: "Test",
    is_preset: false,
    date_modified: 1,
    saveStateContent: JSON.stringify({
      version: 1,
      filterName: "test",
      strictness: {name: "Semi-Strict"},
      style: "Normal",
      metaData: {filterVersion: "1.2.3"},
      changeGroups: [{groupChanges: [{changeType: "normal"}]}],
    }),
    meta_json_string: {changeCount: 1},
    tags: [],
  };
}

test("writes and reads a valid save state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fb-stateio-"));
  try {
    const file = path.join(dir, "state.filterBladeSaveFile");
    await writeSaveStateFile(file, validState());
    const parsed = await readSaveStateFile(file);
    assert.equal(saveStateFilterVersion(parsed), "1.2.3");
    assert.equal(saveStateChangeCount(parsed), 1);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("rejects a missing saveStateContent", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fb-stateio-"));
  try {
    const file = path.join(dir, "bad.filterBladeSaveFile");
    await writeFile(file, JSON.stringify({display_name: "bad"}));
    await assert.rejects(() => readSaveStateFile(file), /STATE_INVALID/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("rejects invalid JSON content", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fb-stateio-"));
  try {
    const file = path.join(dir, "bad.filterBladeSaveFile");
    await writeFile(file, JSON.stringify({display_name: "bad", saveStateContent: "not json"}));
    await assert.rejects(() => readSaveStateFile(file), /STATE_INVALID/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
