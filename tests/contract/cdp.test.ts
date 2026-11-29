import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {launchChrome} from "../../src/browser/launcher.js";
import {CdpConnection, selectPageTarget} from "../../src/browser/cdp.js";
import {installDialogGuard, type DialogLogEntry} from "../../src/browser/dialog.js";

const enabled = process.env.FILTERBLADE_CONTRACT === "1";

async function killChrome(pid: number): Promise<void> {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {stdio: "ignore"});
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // already gone
  }
}

test("evaluates in a real Chrome page", {skip: !enabled}, async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-cdp-"));
  let pid: number | null = null;
  let cdp: CdpConnection | null = null;
  try {
    const launched = await launchChrome({profileDir: profile, url: "about:blank"});
    pid = launched.pid;
    const target = await selectPageTarget(`http://127.0.0.1:${launched.port}`, "about:blank");
    cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
    assert.equal(await cdp.evaluate("1+1"), 2);
    assert.ok(launched.port > 0);
    assert.equal(await cdp.evaluate("navigator.webdriver"), false);
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
  }
});

test("dialog guard dismisses an agent-initiated confirm", {skip: !enabled}, async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "fb-dialog-"));
  let pid: number | null = null;
  let cdp: CdpConnection | null = null;
  try {
    const launched = await launchChrome({profileDir: profile, url: "about:blank"});
    pid = launched.pid;
    const target = await selectPageTarget(`http://127.0.0.1:${launched.port}`, "about:blank");
    cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
    const logs: DialogLogEntry[] = [];
    installDialogGuard(cdp, () => true, (entry) => logs.push(entry));
    await cdp.send("Page.enable");
    await cdp.evaluate("document.body.innerHTML = '<button id=x>go</button>'");
    await cdp.evaluate("document.getElementById('x').onclick = () => confirm('blocked?')");
    await cdp.evaluate("document.getElementById('x').click()");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.text, "blocked?");
  } finally {
    cdp?.close();
    if (pid != null) await killChrome(pid);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await rm(profile, {recursive: true, force: true});
  }
});
