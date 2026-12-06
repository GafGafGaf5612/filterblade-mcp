import fs from "node:fs/promises";
import path from "node:path";
import {revisionOf} from "../core/revision.js";

export type SnapshotMeta = {
  id: string;
  revision: string;
  label: string;
  tool: string;
  ts: string;
  parentRevision: string | null;
};

const RETENTION = 200;
const RETRY_DELAYS_MS = [50, 100, 150, 200, 250];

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

  constructor(private readonly projectRoot: string) {
    this.stateDir = path.join(projectRoot, "state");
    this.snapshotsDir = path.join(this.stateDir, "snapshots");
    this.indexPath = path.join(this.snapshotsDir, "index.jsonl");
    this.currentPath = path.join(this.stateDir, "current.filterBladeSaveFile");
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

  private async atomicWrite(target: string, contents: string): Promise<void> {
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
    await this.atomicWrite(this.currentPath, JSON.stringify(saveState, null, 2));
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

    await this.atomicWrite(path.join(this.snapshotsDir, `${id}.filterBladeSaveFile`), JSON.stringify(saveState, null, 2));
    const next = [snapshot, ...entries].slice(0, RETENTION);
    await this.writeIndex(next);

    for (const removed of entries.slice(RETENTION - 1)) {
      await fs.rm(path.join(this.snapshotsDir, `${removed.id}.filterBladeSaveFile`), {force: true});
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
    return JSON.parse(await fs.readFile(path.join(this.snapshotsDir, `${safeId}.filterBladeSaveFile`), "utf8")) as unknown;
  }
}
