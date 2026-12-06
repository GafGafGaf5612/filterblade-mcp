import fs from "node:fs/promises";
import path from "node:path";
import {promisify} from "node:util";
import {gzip, gunzip} from "node:zlib";
import {revisionOf} from "../core/revision.js";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export type SnapshotMeta = {
  id: string;
  revision: string;
  label: string;
  tool: string;
  ts: string;
  parentRevision: string | null;
};

export type PendingSelfTest = {
  snapshotId: string;
  startedAt: string;
};

const RETENTION = 200;
const RETRY_DELAYS_MS = [50, 100, 150, 200, 250];
const TEST_ARTIFACT_RETENTION_MS = 60 * 60 * 1000;
const ORPHAN_SNAPSHOT_RETENTION_MS = 24 * 60 * 60 * 1000;
const CLOUD_BACKUP_RETENTION = 20;

async function withRetry<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

export class StateStore {
  private readonly stateDir: string;
  private readonly snapshotsDir: string;
  private readonly indexPath: string;
  private readonly currentPath: string;
  private readonly pendingSelfTestPath: string;
  private readonly diffBasePath: string;

  constructor(private readonly projectRoot: string) {
    this.stateDir = path.join(projectRoot, "state");
    this.snapshotsDir = path.join(this.stateDir, "snapshots");
    this.indexPath = path.join(this.snapshotsDir, "index.jsonl");
    this.currentPath = path.join(this.stateDir, "current.filterBladeSaveFile");
    this.pendingSelfTestPath = path.join(this.stateDir, "self-test.pending.json");
    this.diffBasePath = path.join(this.stateDir, "diff-base.json");
  }

  get root(): string {
    return this.projectRoot;
  }

  get currentFile(): string {
    return this.currentPath;
  }

  private async ensureDirs(): Promise<void> {
    await fs.mkdir(this.snapshotsDir, {recursive: true});
  }

  private async atomicWrite(target: string, contents: string | Buffer): Promise<void> {
    await this.ensureDirs();
    const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
    await fs.writeFile(temp, contents, "utf8");
    await withRetry(() => fs.rename(temp, target));
  }

  private async readIndex(): Promise<SnapshotMeta[]> {
    let text: string;
    try {
      text = await fs.readFile(this.indexPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const entries: SnapshotMeta[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().length === 0) continue;
      try {
        entries.push(JSON.parse(line) as SnapshotMeta);
      } catch {
        // A truncated line from a crash must not make the whole store unusable.
      }
    }
    return entries;
  }

  private async writeIndex(entries: SnapshotMeta[]): Promise<void> {
    const text = entries.map((entry) => JSON.stringify(entry)).join("\n") + (entries.length > 0 ? "\n" : "");
    await this.atomicWrite(this.indexPath, text);
  }

  async writeCurrent(saveState: unknown): Promise<string> {
    const revision = revisionOf(saveState);
    await this.atomicWrite(this.currentPath, JSON.stringify(saveState));
    return revision;
  }

  async readCurrent(): Promise<unknown | null> {
    try {
      return JSON.parse(await fs.readFile(this.currentPath, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async saveSnapshot(
    saveState: unknown,
    meta: Omit<SnapshotMeta, "id" | "revision" | "ts">,
  ): Promise<SnapshotMeta> {
    const revision = revisionOf(saveState);
    const id = revision.replace(/^sha256:/, "");
    const entries = await this.readIndex();
    const existing = entries.find((entry) => entry.id === id);
    if (existing) {
      existing.label = meta.label;
      existing.tool = meta.tool;
      existing.ts = new Date().toISOString();
      existing.parentRevision = meta.parentRevision;
      // Retention deletes by index position. Re-saving a snapshot refreshes it,
      // so it must become the newest entry again; otherwise a fresh pre-snapshot
      // (for example after revert or an edit-and-undo) can sit at the tail and be
      // evicted while the journal still references its id.
      const reordered = [existing, ...entries.filter((entry) => entry.id !== id)];
      await this.writeIndex(reordered);
      return existing;
    }

    const snapshot: SnapshotMeta = {
      id,
      revision,
      label: meta.label,
      tool: meta.tool,
      ts: new Date().toISOString(),
      parentRevision: meta.parentRevision,
    };

    // Store snapshots gzipped: one save state is roughly 1.8 MB of JSON.
    const compressed = await gzipAsync(Buffer.from(JSON.stringify(saveState), "utf8"));
    await this.atomicWrite(path.join(this.snapshotsDir, `${id}.filterBladeSaveFile.gz`), compressed);
    const next = [snapshot, ...entries].slice(0, RETENTION);
    await this.writeIndex(next);

    for (const removed of entries.slice(RETENTION - 1)) {
      await fs.rm(path.join(this.snapshotsDir, `${removed.id}.filterBladeSaveFile`), {force: true});
      await fs.rm(path.join(this.snapshotsDir, `${removed.id}.filterBladeSaveFile.gz`), {force: true});
    }

    return snapshot;
  }

  async listSnapshots(limit = RETENTION): Promise<SnapshotMeta[]> {
    const entries = await this.readIndex();
    return entries.slice(0, Math.max(0, Math.min(limit, RETENTION)));
  }

  async readSnapshot(id: string): Promise<unknown> {
    const safeId = id.replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(safeId)) throw new Error("SNAPSHOT_NOT_FOUND");
    const base = path.join(this.snapshotsDir, safeId);
    try {
      const compressed = await fs.readFile(`${base}.filterBladeSaveFile.gz`);
      return JSON.parse((await gunzipAsync(compressed)).toString("utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      return JSON.parse(await fs.readFile(`${base}.filterBladeSaveFile`, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("SNAPSHOT_NOT_FOUND");
      throw error;
    }
  }

  async deleteSnapshot(id: string): Promise<boolean> {
    const safeId = id.replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(safeId)) throw new Error("SNAPSHOT_NOT_FOUND");
    const entries = await this.readIndex();
    const next = entries.filter((entry) => entry.id !== safeId);
    if (next.length === entries.length) return false;
    await this.writeIndex(next);
    await fs.rm(path.join(this.snapshotsDir, `${safeId}.filterBladeSaveFile.gz`), {force: true});
    await fs.rm(path.join(this.snapshotsDir, `${safeId}.filterBladeSaveFile`), {force: true});
    return true;
  }

  async tagSnapshot(id: string, label: string): Promise<SnapshotMeta> {
    const safeId = id.replace(/^sha256:/, "");
    const entries = await this.readIndex();
    const entry = entries.find((candidate) => candidate.id === safeId);
    if (!entry) throw new Error("SNAPSHOT_NOT_FOUND");
    entry.label = label;
    entry.ts = new Date().toISOString();
    await this.writeIndex(entries);
    return entry;
  }

  async cleanup(now = Date.now()): Promise<{removed: number; freedBytes: number}> {
    await this.ensureDirs();
    let removed = 0;
    let freedBytes = 0;
    const remove = async (file: string): Promise<void> => {
      try {
        const info = await fs.stat(file);
        await fs.rm(file, {force: true});
        removed++;
        freedBytes += info.size;
      } catch {
        // already gone
      }
    };

    // Ad-hoc probe/test saves used to live in state/ forever.
    for (const name of await fs.readdir(this.stateDir)) {
      if (!/^(probe-|mcp-testi-).*\.filterBladeSaveFile$/.test(name)) continue;
      const file = path.join(this.stateDir, name);
      try {
        const info = await fs.stat(file);
        if (now - info.mtimeMs > TEST_ARTIFACT_RETENTION_MS) await remove(file);
      } catch {
        // already gone
      }
    }

    const indexed = new Set((await this.readIndex()).map((entry) => entry.id));
    const cloudBackups: Array<{file: string; mtimeMs: number}> = [];
    for (const name of await fs.readdir(this.snapshotsDir)) {
      if (!name.endsWith(".filterBladeSaveFile") && !name.endsWith(".filterBladeSaveFile.gz")) continue;
      const file = path.join(this.snapshotsDir, name);
      try {
        const info = await fs.stat(file);
        if (name.startsWith("cloud-")) {
          cloudBackups.push({file, mtimeMs: info.mtimeMs});
          continue;
        }
        const id = name.replace(/\.filterBladeSaveFile(\.gz)?$/, "");
        if (!indexed.has(id) && now - info.mtimeMs > ORPHAN_SNAPSHOT_RETENTION_MS) {
          await remove(file);
        }
      } catch {
        // already gone
      }
    }

    cloudBackups.sort((left, right) => right.mtimeMs - left.mtimeMs);
    for (const backup of cloudBackups.slice(CLOUD_BACKUP_RETENTION)) {
      await remove(backup.file);
    }
    return {removed, freedBytes};
  }

  async compactSnapshots(limit = RETENTION): Promise<{rewritten: number; freedBytes: number}> {
    await this.ensureDirs();
    let rewritten = 0;
    let freedBytes = 0;
    const migrate = async (file: string): Promise<void> => {
      let raw: string;
      try {
        raw = await fs.readFile(file, "utf8");
      } catch {
        return;
      }
      let compacted: string;
      try {
        compacted = JSON.stringify(JSON.parse(raw));
      } catch {
        return;
      }
      const compressed = await gzipAsync(Buffer.from(compacted, "utf8"));
      await this.atomicWrite(`${file}.gz`, compressed);
      await fs.rm(file, {force: true});
      rewritten++;
      freedBytes += Buffer.byteLength(raw, "utf8") - compressed.length;
    };
    for (const entry of await this.listSnapshots(limit)) {
      await migrate(path.join(this.snapshotsDir, `${entry.id}.filterBladeSaveFile`));
    }
    // Keep the current checkpoint as plain JSON for external tools.
    const current = path.join(this.currentPath);
    try {
      const raw = await fs.readFile(current, "utf8");
      const compacted = JSON.stringify(JSON.parse(raw));
      if (compacted.length < raw.length) {
        await this.atomicWrite(current, compacted);
        freedBytes += Buffer.byteLength(raw, "utf8") - Buffer.byteLength(compacted, "utf8");
      }
    } catch {
      // no current checkpoint
    }
    return {rewritten, freedBytes};
  }

  async writePendingSelfTest(marker: PendingSelfTest): Promise<void> {
    await this.atomicWrite(this.pendingSelfTestPath, JSON.stringify(marker, null, 2));
  }

  async readPendingSelfTest(): Promise<PendingSelfTest | null> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.pendingSelfTestPath, "utf8")) as PendingSelfTest;
      return typeof parsed?.snapshotId === "string" && parsed.snapshotId.length > 0 ? parsed : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async clearPendingSelfTest(): Promise<void> {
    await fs.rm(this.pendingSelfTestPath, {force: true});
  }

  async writeDiffBase(revision: string): Promise<void> {
    await this.atomicWrite(this.diffBasePath, JSON.stringify({revision}, null, 2));
  }

  async readDiffBase(): Promise<string | null> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.diffBasePath, "utf8")) as {revision?: unknown};
      return typeof parsed?.revision === "string" ? parsed.revision : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}
