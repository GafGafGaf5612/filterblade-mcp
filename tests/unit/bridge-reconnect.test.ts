import test from "node:test";
import assert from "node:assert/strict";
import {Bridge} from "../../src/filterblade/bridge.js";
import type {CdpConnection} from "../../src/browser/cdp.js";

function fakeCdp(options: {closed: boolean; label: string; onUse?: () => void}): CdpConnection {
  const cdp = {
    isClosed: options.closed,
    async evaluate(expression: string): Promise<unknown> {
      options.onUse?.();
      if (expression === "location.href") return "https://www.filterblade.xyz/?game=Poe2";
      if (expression.includes("=== 'object'")) return true;
      return true;
    },
    async send(): Promise<unknown> {
      options.onUse?.();
      return {result: {objectId: `${options.label}-object`}};
    },
    async callFunctionOn(_objectId: string, _fn: string, _args: unknown[]): Promise<unknown> {
      options.onUse?.();
      return {ok: true, source: options.label};
    },
  };
  return cdp as unknown as CdpConnection;
}

test("Bridge reconnects lazily after the CDP socket closes", async () => {
  let oldUsed = false;
  const oldCdp = fakeCdp({closed: true, label: "old", onUse: () => (oldUsed = true)});
  const nextCdp = fakeCdp({closed: false, label: "new"});
  let reconnects = 0;
  const bridge = new Bridge(oldCdp, "https://www.filterblade.xyz", async () => {
    reconnects++;
    return nextCdp;
  });

  const result = (await bridge.call("status")) as {ok: boolean; source: string};
  assert.deepEqual(result, {ok: true, source: "new"});
  assert.equal(reconnects, 1);
  assert.equal(oldUsed, false);

  // A live connection is reused for the next call.
  await bridge.call("status");
  assert.equal(reconnects, 1);
});
