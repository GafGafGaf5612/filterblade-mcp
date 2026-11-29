import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm, writeFile, mkdir} from "node:fs/promises";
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
