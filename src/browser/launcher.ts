import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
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

export async function launchChrome(options: {
  profileDir: string;
  url: string;
  port?: number;
}): Promise<{pid: number; port: number}> {
  const chrome = findChrome();
  await fsp.mkdir(options.profileDir, {recursive: true});
  const portFile = path.join(options.profileDir, "DevToolsActivePort");
  const previousPortFile = await fsp.readFile(portFile, "utf8").catch(() => null);
  const startedAt = Date.now();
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
  child.unref();
  const pid = child.pid;
  if (pid == null) throw new Error("BROWSER_START_FAILED: no Chrome pid");

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    let stale = false;
    try {
      const text = await fsp.readFile(portFile, "utf8");
      const info = await fsp.stat(portFile);
      stale = previousPortFile === text && info.mtimeMs < startedAt - 1000;
    } catch {
      // a fixed port may not write the file immediately, or at all
    }
    if (!stale) {
      const actualPort = (await readDevToolsPort(options.profileDir).catch(() => ({port}))).port;
      if (actualPort === port && (await isPortReachable(port))) return {pid, port};
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // the child already exited or is not signalable
  }
  throw new Error(
    `BROWSER_START_FAILED: DevToolsActivePort did not become live within 15s for ${options.profileDir}; close Chrome using that profile and retry`,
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

async function lockIsLive(lockPath: string): Promise<boolean> {
  try {
    const existing = JSON.parse(await fsp.readFile(lockPath, "utf8")) as {pid?: number};
    if (existing.pid != null) return isPidAlive(existing.pid);
  } catch {
    // unreadable or partially written
  }
  try {
    const info = await fsp.stat(lockPath);
    return Date.now() - info.mtimeMs < 10_000;
  } catch {
    return false;
  }
}

export async function acquireLockFile(lockPath: string): Promise<{release: () => Promise<void>}> {
  await fsp.mkdir(path.dirname(lockPath), {recursive: true});
  const payload = JSON.stringify({pid: process.pid, startedAt: new Date().toISOString()});

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fsp.writeFile(lockPath, payload, {encoding: "utf8", flag: "wx"});
      return {
        release: async () => {
          try {
            const current = JSON.parse(await fsp.readFile(lockPath, "utf8")) as {pid?: number};
            if (current.pid === process.pid) await fsp.rm(lockPath, {force: true});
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
      await fsp.rm(lockPath, {force: true});
    }
  }

  throw new Error(`LOCKED: could not acquire ${lockPath}`);
}

export async function acquireServerLock(projectRoot: string): Promise<{release: () => Promise<void>}> {
  return acquireLockFile(path.join(projectRoot, ".data", "filterblade-mcp.lock"));
}
