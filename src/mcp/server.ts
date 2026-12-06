#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CdpConnection,
  isFilterBladeUrl,
  listPageTargets,
  waitForAppPage,
  type PageTarget,
} from "../browser/cdp.js";
import {installDialogGuard, type DialogLogEntry} from "../browser/dialog.js";
import {
  acquireLockFile,
  acquireServerLock,
  launchChrome,
  readAgentPort,
  readDevToolsPort,
} from "../browser/launcher.js";
import {Bridge} from "../filterblade/bridge.js";
import {FingerprintGate} from "../filterblade/fingerprint.js";
import {FilterBladeSession} from "../filterblade/session.js";
import {StateStore} from "../state/store.js";
import {createServer} from "./tools.js";

const APP_URL = "https://www.filterblade.xyz/?game=Poe2";
const APP_ORIGIN = "https://www.filterblade.xyz";

function log(message: string): void {
  process.stderr.write(`[filterblade-mcp ${new Date().toISOString()}] ${message}\n`);
}

function resolveProjectRoot(): string {
  const configured = process.env.FILTERBLADE_PROJECT_ROOT;
  return path.resolve(configured && configured.length > 0 ? configured : process.cwd());
}

function defaultProfileDir(): string {
  const configured = process.env.FILTERBLADE_PROFILE_DIR;
  if (configured && configured.length > 0) return path.resolve(configured);
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "poe2-filter-agent", "chrome-profile");
  }
  return path.join(os.homedir(), ".local", "share", "poe2-filter-agent", "chrome-profile");
}

async function isReachable(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function profilePorts(profileDir: string): Promise<number[]> {
  const ports: number[] = [];
  const agentPort = await readAgentPort(profileDir);
  if (agentPort != null) ports.push(agentPort);
  try {
    const {port} = await readDevToolsPort(profileDir);
    if (!ports.includes(port)) ports.push(port);
  } catch {
    // no Chrome-managed port file
  }
  return ports;
}

async function findAppTarget(endpoint: string, timeoutMs: number): Promise<PageTarget | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let targets: PageTarget[] = [];
    try {
      targets = await listPageTargets(endpoint);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
      continue;
    }
    const appTabs = targets.filter((target) => isFilterBladeUrl(target.url));
    if (appTabs.length > 1) {
      throw new Error(`MULTIPLE_APP_TABS: found ${appTabs.length} FilterBlade tabs`);
    }
    const single = appTabs[0];
    if (single) return single;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}

async function openAppTab(endpoint: string): Promise<void> {
  const response = await fetch(`${endpoint}/json/new?${encodeURIComponent(APP_URL)}`, {method: "PUT"});
  if (!response.ok) throw new Error(`CDP_OPEN_TAB_FAILED: ${response.status}`);
}

type StartedSession = {
  connection: {current: CdpConnection};
  session: FilterBladeSession;
  port: number;
  profileDir: string;
  launched: boolean;
};

async function startSession(
  projectRoot: string,
  onReconnect?: (cdp: CdpConnection) => void,
): Promise<StartedSession> {
  const profileDir = defaultProfileDir();
  const explicitPort = process.env.FILTERBLADE_CDP_PORT;
  let port: number;
  let launched = false;

  if (explicitPort) {
    port = Number(explicitPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`BAD_CDP_PORT: ${explicitPort}`);
    }
    if (!(await isReachable(port))) {
      throw new Error(`CDP_UNREACHABLE: no Chrome DevTools endpoint on 127.0.0.1:${port}`);
    }
    log(`attaching to Chrome on port ${port}`);
  } else {
    port = 0;
    for (const candidate of await profilePorts(profileDir)) {
      if (await isReachable(candidate)) {
        port = candidate;
        break;
      }
    }
    if (port > 0) {
      log(`attaching to the existing dedicated Chrome on port ${port}`);
    } else {
      log(`launching Chrome with profile ${profileDir}`);
      const result = await launchChrome({profileDir, url: APP_URL});
      port = result.port;
      launched = true;
    }
  }

  const endpoint = `http://127.0.0.1:${port}`;
  let target = await findAppTarget(endpoint, launched ? 30_000 : 2_000);
  if (!target) {
    log("opening a FilterBlade tab");
    await openAppTab(endpoint);
    target = await findAppTarget(endpoint, 30_000);
  }
  if (!target) throw new Error("FILTERBLADE_NOT_LOADED: no FilterBlade tab appeared");

  const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
  const connection = {current: cdp};
  const reconnect = async (): Promise<CdpConnection> => {
    log("CDP connection closed; reconnecting to the FilterBlade tab");
    let nextTarget = await findAppTarget(endpoint, 2_000);
    if (!nextTarget) {
      log("opening a FilterBlade tab");
      await openAppTab(endpoint);
      nextTarget = await findAppTarget(endpoint, 15_000);
    }
    if (!nextTarget) throw new Error("FILTERBLADE_NOT_LOADED: no FilterBlade tab reappeared");
    const next = await CdpConnection.connect(nextTarget.webSocketDebuggerUrl);
    try {
      await waitForAppPage(next, APP_ORIGIN, 15_000);
      connection.current = next;
      onReconnect?.(next);
      return next;
    } catch (error) {
      next.close();
      throw error;
    }
  };
  try {
    await waitForAppPage(cdp, APP_ORIGIN, 30_000);
    const bridge = new Bridge(cdp, APP_ORIGIN, reconnect);
    await bridge.inject();
    const store = new StateStore(projectRoot);
    try {
      const cleaned = await store.cleanup();
      if (cleaned.removed > 0) {
        log(`cleaned ${cleaned.removed} state files (${Math.round(cleaned.freedBytes / 1024 / 1024)} MB)`);
      }
    } catch (error) {
      log(`state cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const session = new FilterBladeSession(bridge, store, {
      fingerprintGate: new FingerprintGate(projectRoot, bridge),
      browser: launched ? "running" : "attached",
      port,
      profile: profileDir,
      tabCheck: async () => (await listPageTargets(endpoint)).filter((candidate) => isFilterBladeUrl(candidate.url)).length,
    });
    try {
      const recovery = await session.reconcileOperations();
      if (recovery.recoveredDryRuns.length > 0) {
        log(`restored pre-dry-run state for ${recovery.recoveredDryRuns.join(", ")}`);
      }
      if (recovery.recoveredSelfTests.length > 0) {
        log(`restored the pre-self-test filter from ${recovery.recoveredSelfTests.join(", ")}`);
      }
      if (recovery.open.length > 0) {
        log(`RECOVERY_REQUIRED: ${recovery.open.map((operation) => operation.opId).join(", ")}`);
      }
    } catch (error) {
      log(`operation reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {connection, session, port, profileDir, launched};
  } catch (error) {
    cdp.close();
    throw error;
  }
}

function fakeSession(): FilterBladeSession {
  const status = {
    browser: "running" as const,
    port: 0,
    profile: "",
    loggedIn: true,
    userName: "fake",
    filterName: "Fake Filter",
    strictness: "Regular",
    savedStrictness: "Regular",
    style: "Normal",
    changeCount: 0,
    saveLoaded: false,
    customizerLoaded: false,
    customRuleCount: 0,
    sectionCount: 0,
    revision: `sha256:${"0".repeat(64)}`,
    savedRevision: null,
    unsavedChanges: false,
    appVersion: "fake",
    filterVersion: "fake",
    optionFileVersion: "fake",
    fingerprint: "fake",
    verified: true,
    multipleTabs: false,
    locatorStrategy: "exact",
    atRiskRules: [],
  };
  const base = {
    async status(): Promise<typeof status> {
      return status;
    },
  };
  const proxy = new Proxy(base, {
    get(target, property, receiver) {
      if (property in target) return Reflect.get(target, property, receiver);
      if (typeof property === "symbol") return undefined;
      return async () => ({ok: true, fake: true, method: String(property)});
    },
  });
  return proxy as unknown as FilterBladeSession;
}

async function main(): Promise<void> {
  const projectRoot = resolveProjectRoot();
  const fake = process.env.FILTERBLADE_FAKE === "1";
  let lock: {release: () => Promise<void>} | null = null;
  let profileLock: {release: () => Promise<void>} | null = null;
  let connection: {current: CdpConnection} | null = null;
  let session: FilterBladeSession;
  let agentActive = false;
  let dialogEntries: DialogLogEntry[] = [];

  const logDialog = (entry: DialogLogEntry): void => {
    log(`dialog ${entry.type}: ${entry.text}`);
    if (agentActive || !session.isMutationActive()) dialogEntries.push(entry);
  };

  if (fake) {
    log("starting in fake mode (no browser)");
    session = fakeSession();
  } else {
    profileLock = await acquireLockFile(path.join(defaultProfileDir(), "filterblade-mcp.lock"));
    try {
      lock = await acquireServerLock(projectRoot);
    } catch (error) {
      await profileLock.release();
      throw error;
    }
    let started: StartedSession;
    try {
      started = await startSession(projectRoot, (next) => {
        installDialogGuard(next, () => agentActive || session.isMutationActive(), logDialog);
      });
    } catch (error) {
      await lock.release();
      await profileLock.release();
      throw error;
    }
    connection = started.connection;
    session = started.session;
    installDialogGuard(
      connection.current,
      () => agentActive || session.isMutationActive(),
      logDialog,
    );
    log(
      `connected: browser=${started.launched ? "running" : "attached"} port=${started.port} profile=${started.profileDir}`,
    );
  }

  const server = createServer(session, {
    onToolStart: () => {
      agentActive = true;
      dialogEntries = [];
    },
    onToolEnd: () => {
      agentActive = false;
      if (dialogEntries.length === 0) return;
      const text = dialogEntries.map((entry) => `${entry.type}: ${entry.text}`).join("\n");
      dialogEntries = [];
      return {error: `DIALOG_BLOCKED: ${text}`};
    },
  });

  const transport = new StdioServerTransport();
  let shuttingDown = false;

  async function shutdown(code: number): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      connection?.current.close();
    } catch {
      // already disconnected
    }
    try {
      await lock?.release();
    } catch {
      // lock already gone
    }
    try {
      await profileLock?.release();
    } catch {
      // lock already gone
    }
    process.exit(code);
  }

  transport.onclose = () => {
    void shutdown(0);
  };
  // The SDK's stdio transport does not observe EOF on stdin. Without this the
  // process outlives a crashed client, keeps the CDP socket open, and holds the
  // lock files, so the next start fails with LOCKED.
  process.stdin.on("end", () => {
    void shutdown(0);
  });
  process.on("SIGINT", () => {
    void shutdown(0);
  });
  process.on("SIGTERM", () => {
    void shutdown(0);
  });

  await server.connect(transport);
  log(`ready (project ${projectRoot})`);
}

try {
  await main();
} catch (error) {
  log(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
}
