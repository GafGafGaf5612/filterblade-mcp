import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";

const FILTERBLADE_ORIGIN = "https://www.filterblade.xyz";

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

export async function launchChrome(options: {
  profileDir: string;
  url: string;
  port?: number;
}): Promise<{pid: number; port: number}> {
  const chrome = findChrome();
  await fsp.mkdir(options.profileDir, {recursive: true});
  const port = options.port ?? 0;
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
    try {
      const {port: actualPort} = await readDevToolsPort(options.profileDir);
      return {pid, port: actualPort};
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("BROWSER_START_FAILED: DevToolsActivePort did not appear within 15s");
}

export function assertSingleAppTab(targets: Array<{url: string}>): void {
  const appTabs = targets.filter((target) => target.url.startsWith(FILTERBLADE_ORIGIN));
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

export async function acquireServerLock(projectRoot: string): Promise<{release: () => Promise<void>}> {
  const dir = path.join(projectRoot, ".data");
  await fsp.mkdir(dir, {recursive: true});
  const lockPath = path.join(dir, "filterblade-mcp.lock");
  const payload = JSON.stringify({pid: process.pid, startedAt: new Date().toISOString()});

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fsp.open(lockPath, "wx");
      await handle.writeFile(payload, "utf8");
      await handle.close();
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
      let existing: {pid?: number} | null = null;
      try {
        existing = JSON.parse(await fsp.readFile(lockPath, "utf8")) as {pid?: number};
      } catch {
        existing = null;
      }
      if (existing?.pid != null && isPidAlive(existing.pid)) {
        throw new Error(`LOCKED: another MCP server is using this browser (pid ${existing.pid})`);
      }
      await fsp.rm(lockPath, {force: true});
    }
  }

  throw new Error("LOCKED: could not acquire the browser lock");
}
