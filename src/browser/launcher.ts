import fs from "node:fs";
import fsp from "node:fs/promises";
import type {FileHandle} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {spawn, execFileSync} from "node:child_process";
import {isFilterBladeUrl} from "./cdp.js";

export function findChrome(): string {
  const override = process.env.FILTERBLADE_CHROME_PATH;
  if (override) {
    if (!fs.existsSync(override)) throw new Error(`BROWSER_NOT_FOUND: FILTERBLADE_CHROME_PATH does not exist: ${override}`);
    return override;
  }

  const candidates: string[] = [];
  if (process.platform === "win32") {
    const programFiles = process.env.PROGRAMFILES ?? "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    candidates.push(
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }

  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("BROWSER_NOT_FOUND: install Chrome or set FILTERBLADE_CHROME_PATH");
  return found;
}

export async function readDevToolsPort(profileDir: string): Promise<{port: number; browserWsPath: string}> {
  const file = path.join(profileDir, "DevToolsActivePort");
  let text: string;
  try {
    text = await fsp.readFile(file, "utf8");
  } catch {
    throw new Error(`BROWSER_START_FAILED: missing ${file}`);
  }
  const [portLine, pathLine] = text.split(/\r?\n/);
  const port = Number(portLine);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !pathLine?.startsWith("/devtools/browser/")) {
    throw new Error(`BROWSER_START_FAILED: malformed ${file}`);
  }
  return {port, browserWsPath: pathLine};
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function isPortReachable(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function agentPortFile(profileDir: string): string {
  return path.join(profileDir, "agent-debug-port");
}

export async function readAgentPort(profileDir: string): Promise<number | null> {
  try {
    const port = Number((await fsp.readFile(agentPortFile(profileDir), "utf8")).trim());
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

async function writeAgentPort(profileDir: string, port: number): Promise<void> {
  await fsp.writeFile(agentPortFile(profileDir), `${port}\n`, "utf8");
}

function findWindowsBrowserPid(port: number, fallback: number): number {
  if (process.platform !== "win32") return fallback;
  const script = [
    "$p=$env:FB_DEBUG_PORT;",
    "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" |",
    "Where-Object { $_.CommandLine -match ('--remote-debugging-port='+$p+'(\\s|$)') -and $_.CommandLine -notlike '*--type=*' } |",
    "Select-Object -First 1 -ExpandProperty ProcessId",
  ].join(" ");
  try {
    const output = execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: {...process.env, FB_DEBUG_PORT: String(port)},
    }).trim();
    const pid = Number(output);
    return Number.isInteger(pid) && pid > 0 ? pid : fallback;
  } catch {
    return fallback;
  }
}

export async function launchChrome(options: {
  profileDir: string;
  url: string;
  port?: number;
}): Promise<{pid: number; port: number}> {
  const chrome = findChrome();
  await fsp.mkdir(options.profileDir, {recursive: true});
  // Port 0 makes Chrome set navigator.webdriver=true, which breaks Cloudflare
  // Turnstile on the PoE OAuth page. Pick a free explicit port instead.
  const port = options.port != null && options.port > 0 ? options.port : await findFreePort();
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${options.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    options.url,
  ];
  const child = spawn(chrome, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  let spawnError: Error | null = null;
  child.on("error", (error) => {
    spawnError = error;
  });
  child.unref();
  const pid = child.pid;
  if (pid == null) throw new Error("BROWSER_START_FAILED: no Chrome pid");

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const launchError = spawnError as Error | null;
    if (launchError) throw new Error(`BROWSER_START_FAILED: ${launchError.message}`);
    if (await isPortReachable(port)) {
      await writeAgentPort(options.profileDir, port);
      return {pid: findWindowsBrowserPid(port, pid), port};
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const launchError = spawnError as Error | null;
  if (launchError) throw new Error(`BROWSER_START_FAILED: ${launchError.message}`);
  const browserPid = findWindowsBrowserPid(port, pid);
  try {
    process.kill(browserPid, "SIGKILL");
  } catch {
    // the child already exited or is not signalable
  }
  throw new Error(
    `BROWSER_START_FAILED: DevTools endpoint on ${port} did not become live within 15s for ${options.profileDir}; close Chrome using that profile and retry`,
  );
}

export function assertSingleAppTab(targets: Array<{url: string}>): void {
  const appTabs = targets.filter((target) => isFilterBladeUrl(target.url));
  if (appTabs.length > 1) throw new Error(`MULTIPLE_APP_TABS: found ${appTabs.length} FilterBlade tabs`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

type LockPayload = {
  pid: number;
  startedAt: string;
  token: string;
  processStartedAt: string;
};

function processStartTime(pid: number): number | null {
  if (pid === process.pid) return Date.now() - process.uptime() * 1000;
  try {
    let output: string;
    if (process.platform === "win32") {
      const script = [
        "$p = Get-CimInstance Win32_Process -Filter \"ProcessId=" + pid + "\" -ErrorAction SilentlyContinue |",
        "Select-Object -First 1 -ExpandProperty CreationDate;",
        "if ($p) { $p.ToUniversalTime().ToString('o') }",
      ].join(" ");
      output = execFileSync("powershell", ["-NoProfile", "-Command", script], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } else {
      output = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    }
    const started = Date.parse(output);
    return Number.isFinite(started) ? started : null;
  } catch {
    return null;
  }
}

function ownProcessStartedAt(): string {
  return new Date(Date.now() - process.uptime() * 1000).toISOString();
}

async function lockIsLive(lockPath: string): Promise<boolean> {
  let existing: Partial<LockPayload> | null = null;
  try {
    existing = JSON.parse(await fsp.readFile(lockPath, "utf8")) as Partial<LockPayload>;
  } catch {
    // unreadable or partially written
  }
  if (existing != null && typeof existing.pid === "number") {
    if (!isPidAlive(existing.pid)) return false;
    const recorded = typeof existing.processStartedAt === "string" ? Date.parse(existing.processStartedAt) : NaN;
    if (Number.isFinite(recorded)) {
      const actual = processStartTime(existing.pid);
      // A live PID whose start time does not match the record is a reused PID,
      // so the lock is stale despite process.kill(pid, 0) succeeding.
      if (actual != null && Math.abs(actual - recorded) > 5_000) return false;
    }
    return true;
  }
  try {
    const info = await fsp.stat(lockPath);
    return Date.now() - info.mtimeMs < 10_000;
  } catch {
    return false;
  }
}

async function reclaimStaleLock(lockPath: string): Promise<boolean> {
  const reclaimPath = `${lockPath}.reclaim`;
  let handle: FileHandle;
  try {
    handle = await fsp.open(reclaimPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    // Re-check under the reclaim lock: another process may have replaced the
    // stale file between the caller's check and this moment.
    if (await lockIsLive(lockPath)) return false;
    await fsp.rm(lockPath, {force: true});
    return true;
  } finally {
    await handle.close().catch(() => undefined);
    await fsp.rm(reclaimPath, {force: true}).catch(() => undefined);
  }
}

export async function acquireLockFile(lockPath: string): Promise<{release: () => Promise<void>}> {
  await fsp.mkdir(path.dirname(lockPath), {recursive: true});
  const token = randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    processStartedAt: ownProcessStartedAt(),
    token,
  });

  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await fsp.writeFile(lockPath, payload, {encoding: "utf8", flag: "wx"});
      return {
        release: async () => {
          try {
            const current = JSON.parse(await fsp.readFile(lockPath, "utf8")) as Partial<LockPayload>;
            if (current.token === token) await fsp.rm(lockPath, {force: true});
          } catch {
            // already gone
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await lockIsLive(lockPath)) {
        throw new Error(`LOCKED: another MCP server holds ${lockPath}`);
      }
      if (!(await reclaimStaleLock(lockPath))) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }

  throw new Error(`LOCKED: could not acquire ${lockPath}`);
}

export async function acquireServerLock(projectRoot: string): Promise<{release: () => Promise<void>}> {
  return acquireLockFile(path.join(projectRoot, ".data", "filterblade-mcp.lock"));
}
