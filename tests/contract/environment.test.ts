import test from "node:test";
import assert from "node:assert/strict";

// Contract tests are skipped unless FILTERBLADE_CONTRACT=1. Without this guard
// `npm run test:contract` would skip every test and still exit 0, which looks
// like a green run. Fail the run instead so a missing flag is visible.
test("contract suite is explicitly enabled", () => {
  assert.equal(
    process.env.FILTERBLADE_CONTRACT,
    "1",
    "Set FILTERBLADE_CONTRACT=1 to run the contract suite; without it every contract test is skipped",
  );
});
