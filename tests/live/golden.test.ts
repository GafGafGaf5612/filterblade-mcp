import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

test("golden export matches the reference seven files", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  const out = await mkdtemp(path.join(os.tmpdir(), "fb-golden-"));
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    const current = await session.status();
    await session.loadState("tests/fixtures/start.filterBladeSaveFile", current.revision);
    const result = await session.exportAll({outDir: out});

    const expectedNames = [
      "asdasdascxzc_0_Soft.filter",
      "asdasdascxzc_1_Regular.filter",
      "asdasdascxzc_2_Semi-Strict.filter",
      "asdasdascxzc_3_Strict.filter",
      "asdasdascxzc_4_Very Strict.filter",
      "asdasdascxzc_5_Uber Strict.filter",
      "asdasdascxzc_6_Uber Plus Strict.filter",
    ];
    assert.equal(result.files.length, 7);
    for (const file of result.files) {
      const expected = path.join("tests", "fixtures", "expected", expectedNames[file.index] ?? "");
      assert.equal(sha256(await readFile(file.path)), sha256(await readFile(expected)));
    }
  } finally {
    cdp.close();
    await rm(out, {recursive: true, force: true});
  }
});
