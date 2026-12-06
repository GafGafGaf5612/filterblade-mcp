import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile, mkdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {readDevToolsPort, findChrome, assertSingleAppTab, acquireServerLock} from "../../src/browser/launcher.js";
import {isFilterBladeUrl} from "../../src/browser/cdp.js";

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "fb-browser-"));
}

test("reads the Chrome DevTools port and browser path", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "DevToolsActivePort"), "12345\n/devtools/browser/abc\n");
    assert.deepEqual(await readDevToolsPort(dir), {port: 12345, browserWsPath: "/devtools/browser/abc"});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("rejects a malformed DevToolsActivePort file", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "DevToolsActivePort"), "not-a-port\n");
    await assert.rejects(() => readDevToolsPort(dir), /BROWSER_START_FAILED/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("findChrome honors FILTERBLADE_CHROME_PATH", async () => {
  const dir = await tempDir();
  const fake = path.join(dir, "chrome.exe");
  try {
    await writeFile(fake, "");
    const previous = process.env.FILTERBLADE_CHROME_PATH;
    process.env.FILTERBLADE_CHROME_PATH = fake;
    try {
      assert.equal(findChrome(), fake);
    } finally {
      if (previous === undefined) delete process.env.FILTERBLADE_CHROME_PATH;
      else process.env.FILTERBLADE_CHROME_PATH = previous;
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("refuses two FilterBlade tabs", () => {
  assert.throws(
    () =>
      assertSingleAppTab([
        {url: "https://www.filterblade.xyz/?game=Poe2"},
        {url: "https://www.filterblade.xyz/?game=Poe1"},
      ]),
    /MULTIPLE_APP_TABS/,
  );
});

test("accepts one FilterBlade tab", () => {
  assert.doesNotThrow(() => assertSingleAppTab([{url: "https://www.filterblade.xyz/?game=Poe2"}]));
});

test("matches the FilterBlade origin exactly", () => {
  assert.equal(isFilterBladeUrl("https://www.filterblade.xyz/?game=Poe2"), true);
  assert.equal(isFilterBladeUrl("https://www.filterblade.xyz@evil.com/"), false);
  assert.equal(isFilterBladeUrl("https://www.filterblade.xyz.evil.com/"), false);
  assert.equal(isFilterBladeUrl("http://www.filterblade.xyz/"), false);
  assert.doesNotThrow(() => assertSingleAppTab([{url: "https://www.filterblade.xyz@evil.com/"}]));
});

test("a reused PID does not keep a stale lock alive", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".data"), {recursive: true});
    await writeFile(
      path.join(dir, ".data", "filterblade-mcp.lock"),
      JSON.stringify({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        processStartedAt: "2000-01-01T00:00:00.000Z",
        token: "old-owner",
      }),
    );
    const lock = await acquireServerLock(dir);
    await lock.release();
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("releasing a lock does not delete a successor lock", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".data"), {recursive: true});
    const lockPath = path.join(dir, ".data", "filterblade-mcp.lock");
    const lock = await acquireServerLock(dir);
    const current = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
    await writeFile(lockPath, JSON.stringify({...current, token: "successor"}), "utf8");

    await lock.release();
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).token, "successor");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("two servers racing for a stale lock elect one owner", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".data"), {recursive: true});
    await writeFile(
      path.join(dir, ".data", "filterblade-mcp.lock"),
      JSON.stringify({pid: 999999, startedAt: new Date().toISOString()}),
    );
    const results = await Promise.allSettled([acquireServerLock(dir), acquireServerLock(dir)]);
    const winners = results.filter((result) => result.status === "fulfilled");
    assert.equal(winners.length, 1);
    if (winners[0]?.status === "fulfilled") await winners[0].value.release();
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("server lock is exclusive and stale locks are reclaimed", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".data"), {recursive: true});
    const lock = await acquireServerLock(dir);
    await assert.rejects(() => acquireServerLock(dir), /LOCKED/);
    await lock.release();

    await writeFile(
      path.join(dir, ".data", "filterblade-mcp.lock"),
      JSON.stringify({pid: 999999, startedAt: Date.now()}),
    );
    const again = await acquireServerLock(dir);
    await again.release();

    await writeFile(path.join(dir, ".data", "filterblade-mcp.lock"), "");
    await assert.rejects(() => acquireServerLock(dir), /LOCKED/);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
