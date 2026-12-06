import path from "node:path";
import {CdpConnection, selectFilterBladeTarget, waitForAppPage} from "../../src/browser/cdp.js";
import {Bridge} from "../../src/filterblade/bridge.js";
import {FilterBladeSession} from "../../src/filterblade/session.js";
import type {CustomRuleDetails} from "../../src/filterblade/types.js";
import {StateStore} from "../../src/state/store.js";

export const FIXTURE = path.join("tests", "fixtures", "start.filterBladeSaveFile");

function endpoint(): string {
  return `http://127.0.0.1:${process.env.FILTERBLADE_CDP_PORT ?? "9222"}`;
}

export async function connectLive(): Promise<{
  cdp: CdpConnection;
  bridge: Bridge;
  session: FilterBladeSession;
  store: StateStore;
}> {
  const target = await selectFilterBladeTarget(endpoint());
  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, 60_000);
  await waitForAppPage(cdp, "https://www.filterblade.xyz");
  const bridge = new Bridge(cdp);
  await bridge.inject();
  const store = new StateStore(process.cwd());
  const session = new FilterBladeSession(bridge, store);
  return {cdp, bridge, session, store};
}

export async function ensureCustomizer(cdp: CdpConnection): Promise<boolean> {
  const loaded = (): Promise<boolean> =>
    cdp.evaluate<boolean>(
      "!!(window.gFilterBlade && window.gFilterBlade.customizeTree && window.gFilterBlade.customizeTree.isLoaded)",
    );
  if (await loaded()) return true;
  await cdp.evaluate(`(() => {
    const start = document.getElementById("startBigBtn_Customizer");
    const nav = document.getElementById("navBarBtncustomize");
    if (start && start.offsetParent !== null) start.click();
    else if (nav) nav.click();
    else throw new Error("no customize button");
    return true;
  })()`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await loaded()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

export async function loadFixture(session: FilterBladeSession): Promise<void> {
  const status = await session.status();
  await session.loadState(FIXTURE, status.revision, {allowBaseMismatch: true});
}

/** Return an editable custom rule, adding one from a frozen template if none is loaded. */
export async function ensureCustomRule(
  session: FilterBladeSession,
  cdp: CdpConnection,
): Promise<{rule: CustomRuleDetails; created: boolean} | null> {
  if (!(await ensureCustomizer(cdp))) return null;
  const listed = await session.listCustomRules();
  const editable = listed.rules.find((rule) => !rule.frozen);
  if (editable) {
    return {rule: await session.getCustomRule(editable.entryId), created: false};
  }
  const materialized = new Set(listed.rules.map((rule) => rule.entryId));
  const entries = await session.listEntries({kind: "custom", limit: 200});
  const template = entries.entries.find((entry) => !materialized.has(entry.entryId));
  if (!template) return null;
  const created = await session.editCustomRule({
    expectedRevision: (await session.status()).revision,
    ops: [{op: "add", templateEntryId: template.entryId, name: `Live Test ${Date.now()}`}],
  });
  return {rule: await session.getCustomRule(created.createdEntryId!), created: true};
}

export async function removeCustomRule(session: FilterBladeSession, entryId: string): Promise<void> {
  try {
    await session.getCustomRule(entryId);
  } catch {
    return;
  }
  await session.editCustomRule({
    expectedRevision: (await session.status()).revision,
    ops: [{entryId, op: "remove"}],
  });
}
