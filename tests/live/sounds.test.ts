import test from "node:test";
import assert from "node:assert/strict";
import {access, rm} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import {StateStore} from "../../src/state/store.js";

const live = process.env.FILTERBLADE_LIVE === "1";
const endpoint = `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;

test("live custom sound upload, export, and remove", {skip: !live}, async () => {
  const projectRoot = process.cwd();
  const directory = path.join(projectRoot, "state", "live-sounds");
  const target = await selectFilterBladeTarget(endpoint);
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  const name = `Agent Test Sound ${Date.now()}.mp3`;
  try {
    await waitForAppPage(cdp, "https://www.filterblade.xyz");
    const bridge = new Bridge(cdp);
    await bridge.inject();
    const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
    await session.removeCustomSound(name).catch(() => undefined);
    const uploaded = await session.uploadCustomSound({
      name,
      base64: Buffer.from("agent-test-sound-bytes").toString("base64"),
      mime: "audio/mpeg",
    });
    assert.equal(uploaded.name, name);
    assert.ok(uploaded.bytes > 0);
    assert.ok(uploaded.sounds.some((sound) => sound.name === name));

    const exported = await session.exportCustomSounds({path: "state/live-sounds"});
    assert.ok(exported.files.some((file) => file.name === name));
    await access(directory);

    const removed = await session.removeCustomSound(name);
    assert.equal(removed.sounds.some((sound) => sound.name === name), false);
  } finally {
    await cdp.close();
    await rm(directory, {recursive: true, force: true});
  }
});
