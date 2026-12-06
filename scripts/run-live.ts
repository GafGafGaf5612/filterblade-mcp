import {spawn} from "node:child_process";
import {mkdir, rm, writeFile} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../src/browser/cdp.js";
import {Bridge} from "../src/filterblade/bridge.js";
import {FilterBladeSession} from "../src/filterblade/session.js";
import {isSaveState} from "../src/filterblade/selftest.js";
import {StateStore} from "../src/state/store.js";

if (process.env.FILTERBLADE_LIVE !== "1") {
  throw new Error("Set FILTERBLADE_LIVE=1 and FILTERBLADE_CDP_PORT to the live browser before running live tests");
}

const projectRoot = process.cwd();
const port = process.env.FILTERBLADE_CDP_PORT ?? "9222";
const endpoint = `http://127.0.0.1:${port}`;
const target = await selectFilterBladeTarget(endpoint);
const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
const bridge = new Bridge(cdp);
await waitForAppPage(cdp, "https://www.filterblade.xyz");
await bridge.inject();
const session = new FilterBladeSession(bridge, new StateStore(projectRoot));

const before = await session.getState();
const hasBefore = isSaveState(before);
let backupPath: string | null = null;
if (hasBefore) {
  const backupDir = path.join(projectRoot, ".data");
  await mkdir(backupDir, {recursive: true});
  backupPath = path.join(backupDir, `live-backup-${process.pid}-${Date.now()}.filterBladeSaveFile`);
  await writeFile(backupPath, JSON.stringify(before, null, 2), "utf8");
  console.log(`[live] saved the pre-test filter to ${backupPath}`);
} else {
  console.warn("[live] no filter is loaded; the tests cannot restore a pre-test state");
}

function runTests(): Promise<number> {
  return new Promise((resolve, reject) => {
    const args = ["--import", "tsx", "--test", "--test-concurrency=1", "tests/live/*.test.ts"];
    const child = spawn(process.execPath, args, {
      cwd: projectRoot,
      env: process.env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

let exitCode = 1;
try {
  exitCode = await runTests();
} finally {
  if (hasBefore) {
    try {
      const status = await session.status();
      await bridge.call("loadState", [JSON.stringify(before), status.revision], 120_000);
      const restored = await session.getState();
      const ok =
        isSaveState(restored) &&
        (restored as {saveStateContent?: unknown}).saveStateContent ===
          (before as {saveStateContent?: unknown}).saveStateContent;
      if (ok) {
        console.log("[live] restored the pre-test filter");
        if (backupPath) await rm(backupPath, {force: true});
      } else {
        console.error(`[live] restore verification failed; backup kept at ${backupPath}`);
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    } catch (error) {
      console.error(
        `[live] restore failed: ${error instanceof Error ? error.message : String(error)}; backup kept at ${backupPath}`,
      );
      exitCode = exitCode === 0 ? 1 : exitCode;
    }
  }
  cdp.close();
}

process.exit(exitCode);
