import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {assertInsideProject, PathOutsideProjectError} from "../../src/core/paths.js";

const root = path.resolve("E:/poefilter");

test("rejects traversal", () => {
  assert.throws(() => assertInsideProject(root, "../secret.filter"), /PATH_OUTSIDE_PROJECT/);
});

test("accepts a child path", () => {
  assert.equal(assertInsideProject(root, "filters/a.filter"), path.resolve(root, "filters/a.filter"));
});

test("rejects an absolute path outside the root", () => {
  assert.throws(() => assertInsideProject(root, "C:/Windows/System32/drivers/etc/hosts"), PathOutsideProjectError);
});

test("rejects a sibling with a shared prefix", () => {
  assert.throws(() => assertInsideProject(root, "../poefilter-evil/file.filter"), /PATH_OUTSIDE_PROJECT/);
});

test("accepts the root itself", () => {
  assert.equal(assertInsideProject(root, "."), root);
});
