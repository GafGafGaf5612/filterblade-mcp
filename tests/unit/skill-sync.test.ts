import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import path from "node:path";

test("installed skill matches the source copy", async () => {
  const source = await readFile(path.join("skill", "SKILL.md"), "utf8");
  const installed = await readFile(path.join(".opencode", "skills", "poe2-lootfilter", "SKILL.md"), "utf8");
  assert.equal(installed, source);
});
