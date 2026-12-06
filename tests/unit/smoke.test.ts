import test from "node:test";
import assert from "node:assert/strict";
import {BRIDGE_GLOBAL, BRIDGE_SOURCE, BRIDGE_VERSION} from "../../src/filterblade/bridgeSource.js";

test("bridge source is versioned and self-consistent", () => {
  assert.ok(Number.isInteger(BRIDGE_VERSION) && BRIDGE_VERSION > 0);
  assert.match(BRIDGE_SOURCE, new RegExp(`window\\.${BRIDGE_GLOBAL} = bridge`));
  assert.match(BRIDGE_SOURCE, new RegExp(`version: ${BRIDGE_VERSION}`));
});
