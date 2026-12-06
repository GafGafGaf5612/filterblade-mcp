import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../src/browser/cdp.js";
import {Bridge} from "../src/filterblade/bridge.js";
import {FilterBladeSession} from "../src/filterblade/session.js";
import {StateStore} from "../src/state/store.js";

const port = process.env.FILTERBLADE_CDP_PORT;
if (!port) throw new Error("Set FILTERBLADE_CDP_PORT to the live Chrome debugging port");

const target = await selectFilterBladeTarget(`http://127.0.0.1:${port}`);
const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
try {
  await waitForAppPage(cdp, "https://www.filterblade.xyz");
  const bridge = new Bridge(cdp);
  await bridge.inject();
  const session = new FilterBladeSession(bridge, new StateStore(process.cwd()));
  const result = await session.saveState();
  console.log(JSON.stringify(result, null, 2));
} finally {
  cdp.close();
}
