import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type OperationPhase =
  | "prepared"
  | "applying"
  | "applied"
  | "committed"
  | "rolled_back"
  | "failed"
  | "unknown";

export type OperationRecord = {
  opId: string;
  tool: string;
  requestHash: string;
  idempotencyKey: string | null;
  phase: OperationPhase;
  /** True when the tool changes the page revision, so reconciliation can infer the outcome. */
  revisionObservable: boolean;
  /** True when the operation is a dry run. A dry run must never leave changes behind. */
  dryRun: boolean;
  expectedRevision: string | null;
  preRevision: string;
  preSnapshotId: string | null;
  postRevision: string | null;
  result: unknown | null;
  error: string | null;
  startedAt: string;
  updatedAt: string;
};

export type BeginOperationInput = {
  tool: string;
  requestHash: string;
  idempotencyKey?: string | null;
  revisionObservable?: boolean;
  dryRun?: boolean;
  /** Records still owned by this process must not be reconciled underneath it. */
  activeOpIds?: ReadonlySet<string>;
  expectedRevision: string | null;
  preRevision: string;
};

export type BeginOperationResult = {
  record: OperationRecord;
  cachedResult?: unknown;
};

type StoredRecord = {file: string; record: OperationRecord};

const TERMINAL = new Set<OperationPhase>(["committed", "rolled_back", "failed"]);
const RETENTION = 200;
const RETRY_DELAYS_MS = [50, 100, 150, 200, 250];

function isTerminal(phase: OperationPhase): boolean {
  return TERMINAL.has(phase);
}

export function isTerminalPhase(phase: OperationPhase): boolean {
  return isTerminal(phase);
}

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

export class OperationJournal {
  private readonly dir: string;

  constructor(projectRoot: string) {
    this.dir = path.join(projectRoot, "state", "operations");
  }

  async begin(input: BeginOperationInput): Promise<BeginOperationResult> {
    await this.reconcile(input.preRevision, input.activeOpIds);
    const records = await this.listStored();
    if (input.idempotencyKey) {
      const previous = records
        .filter(({record}) => record.idempotencyKey === input.idempotencyKey)
        .sort((left, right) => right.record.startedAt.localeCompare(left.record.startedAt))[0];
      if (previous) {
        if (previous.record.requestHash !== input.requestHash || previous.record.tool !== input.tool) {
          throw new Error(`IDEMPOTENCY_KEY_REUSED: ${input.idempotencyKey}`);
        }
        if (previous.record.phase === "committed") {
          if (previous.record.result == null) {
            throw new Error(`OPERATION_COMMITTED_NO_RESULT: ${previous.record.opId}`);
          }
          return {record: previous.record, cachedResult: previous.record.result};
        }
        // A failed or rolled-back operation had no applied effect. The same
        // key and payload may safely start a fresh attempt.
        if (previous.record.phase !== "failed" && previous.record.phase !== "rolled_back") {
          throw new Error(`RECOVERY_REQUIRED: ${previous.record.opId}`);
        }
      }
    }

    const open = records.filter(({record}) => !isTerminal(record.phase));
    if (open.length > 0) {
      throw new Error(`RECOVERY_REQUIRED: ${open[0]!.record.opId}`);
    }

    const now = new Date().toISOString();
    const record: OperationRecord = {
      opId: randomUUID(),
      tool: input.tool,
      requestHash: input.requestHash,
      idempotencyKey: input.idempotencyKey ?? null,
      phase: "prepared",
      revisionObservable: input.revisionObservable ?? true,
      dryRun: input.dryRun === true,
      expectedRevision: input.expectedRevision,
      preRevision: input.preRevision,
      preSnapshotId: null,
      postRevision: null,
      result: null,
      error: null,
      startedAt: now,
      updatedAt: now,
    };
    await this.writeRecord(record);
    return {record};
  }

  async attachSnapshot(opId: string, snapshotId: string): Promise<void> {
    await this.update(opId, (record) => {
      record.preSnapshotId = snapshotId;
    });
  }

  async markApplying(opId: string): Promise<void> {
    await this.update(opId, (record) => {
      record.phase = "applying";
    });
  }

  async checkpointApplied(opId: string, result: unknown, postRevision: string): Promise<OperationRecord> {
    return this.update(opId, (record) => {
      record.phase = "applied";
      record.result = result;
      record.postRevision = postRevision;
      record.error = null;
    });
  }

  async complete(opId: string, result: unknown, postRevision: string): Promise<OperationRecord> {
    const updated = await this.update(opId, (record) => {
      record.phase = "committed";
      record.result = result;
      record.postRevision = postRevision;
      record.error = null;
    });
    await this.prune().catch(() => undefined);
    return updated;
  }

  async fail(opId: string, message: string): Promise<OperationRecord> {
    const updated = await this.update(opId, (record) => {
      record.phase = "failed";
      record.error = message;
    });
    await this.prune().catch(() => undefined);
    return updated;
  }

  async markUnknown(opId: string, message: string): Promise<OperationRecord> {
    return this.update(opId, (record) => {
      record.phase = "unknown";
      record.error = message;
    });
  }

  async noteError(opId: string, message: string): Promise<OperationRecord> {
    return this.update(opId, (record) => {
      record.error = message;
    });
  }

  async listOpen(): Promise<OperationRecord[]> {
    const records = await this.listStored();
    return records
      .filter(({record}) => !isTerminal(record.phase))
      .sort((left, right) => left.record.startedAt.localeCompare(right.record.startedAt))
      .map(({record}) => record);
  }

  async listRecent(limit = 20): Promise<OperationRecord[]> {
    const records = await this.listStored();
    return records
      .sort((left, right) => right.record.startedAt.localeCompare(left.record.startedAt))
      .slice(0, Math.max(0, Math.min(limit, RETENTION)))
      .map(({record}) => record);
  }

  async get(opId: string): Promise<OperationRecord | null> {
    let names: string[];
    try {
      names = await withRetry(() => fs.readdir(this.dir));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const name = names.find((candidate) => candidate.endsWith(`-${opId}.json`));
    if (!name) return null;
    let raw: string;
    try {
      raw = await withRetry(() => fs.readFile(path.join(this.dir, name), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error(
        `OPERATION_READ_FAILED: ${opId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      const parsed = JSON.parse(raw) as OperationRecord;
      if (!parsed || parsed.opId !== opId) throw new Error("record opId mismatch");
      return parsed;
    } catch (error) {
      throw new Error(
        `OPERATION_READ_FAILED: ${opId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async findReusable(
    idempotencyKey: string,
    tool: string,
    requestHash: string,
  ): Promise<OperationRecord | null> {
    const records = await this.listStored();
    const previous = records
      .filter(({record}) => record.idempotencyKey === idempotencyKey)
      .sort((left, right) => right.record.startedAt.localeCompare(left.record.startedAt))[0];
    if (!previous) return null;
    if (previous.record.tool !== tool || previous.record.requestHash !== requestHash) {
      throw new Error(`IDEMPOTENCY_KEY_REUSED: ${idempotencyKey}`);
    }
    if (previous.record.phase === "failed" || previous.record.phase === "rolled_back") {
      return null;
    }
    if (previous.record.phase === "committed" && previous.record.result == null) {
      throw new Error(`OPERATION_COMMITTED_NO_RESULT: ${previous.record.opId}`);
    }
    return previous.record;
  }

  async reconcile(currentRevision: string, activeOpIds?: ReadonlySet<string>): Promise<OperationRecord[]> {
    const records = await this.listStored();
    const touched: OperationRecord[] = [];
    for (const {file, record} of records) {
      if (isTerminal(record.phase)) continue;
      // A record still running in this process is not stale, even if the page
      // has not set its busy flag yet. Reconciling it would mark it failed or
      // rolled back while the bridge call is still in flight.
      if (activeOpIds?.has(record.opId)) continue;
      // An explicit unknown means the outcome could not be inferred. Only a
      // human-confirmed recovery may resolve it; a later revision must not
      // silently turn it into a retryable failure.
      if (record.phase === "unknown") continue;
      let next: OperationPhase;
      if (record.phase === "prepared") {
        // No bridge call was sent yet, so no effect can exist.
        next = "failed";
      } else if (record.revisionObservable === false) {
        // Cloud-only tools leave the page revision unchanged. Only an
        // applied checkpoint proves the bridge call returned; anything
        // later may or may not have reached the cloud.
        next = record.phase === "applied" ? "committed" : "unknown";
      } else if (record.postRevision != null && currentRevision === record.postRevision) {
        next = "committed";
      } else if (currentRevision === record.preRevision) {
        next = "rolled_back";
      } else {
        next = "unknown";
      }
      if (next !== record.phase) {
        record.phase = next;
        record.updatedAt = new Date().toISOString();
        await this.writeRecord(record, file);
      }
      touched.push(record);
    }
    return touched;
  }

  async recover(
    opId: string,
    resolution: "rolled_back" | "committed",
    currentRevision?: string,
  ): Promise<OperationRecord> {
    return this.update(opId, (record) => {
      if (isTerminal(record.phase)) throw new Error(`OPERATION_ALREADY_TERMINAL: ${opId}`);
      record.phase = resolution;
      if (resolution === "committed" && currentRevision != null) {
        record.postRevision = currentRevision;
      }
      record.updatedAt = new Date().toISOString();
    });
  }

  private async update(opId: string, mutate: (record: OperationRecord) => void): Promise<OperationRecord> {
    const records = await this.listStored();
    const found = records.find(({record}) => record.opId === opId);
    if (!found) throw new Error(`OPERATION_NOT_FOUND: ${opId}`);
    const previousPhase = found.record.phase;
    mutate(found.record);
    if (isTerminal(previousPhase) && found.record.phase !== previousPhase) {
      throw new Error(`OPERATION_ALREADY_TERMINAL: ${opId}`);
    }
    found.record.updatedAt = new Date().toISOString();
    await this.writeRecord(found.record, found.file);
    return found.record;
  }

  private async listStored(): Promise<StoredRecord[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: StoredRecord[] = [];
    const corrupt: string[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(this.dir, name);
      try {
        const parsed = JSON.parse(await fs.readFile(file, "utf8")) as OperationRecord;
        if (parsed && typeof parsed.opId === "string" && typeof parsed.phase === "string") {
          records.push({file, record: parsed});
        } else {
          // A parsed but malformed record is as dangerous as an unreadable one.
          corrupt.push(name);
        }
      } catch {
        // A truncated operation file must not be silently treated as absent:
        // that would hide an unfinished mutation and let a retry proceed.
        corrupt.push(name);
      }
    }
    if (corrupt.length > 0) {
      throw new Error(`OPERATION_JOURNAL_CORRUPT: ${corrupt.join(", ")}`);
    }
    return records;
  }

  private async writeRecord(record: OperationRecord, existingFile?: string): Promise<void> {
    await fs.mkdir(this.dir, {recursive: true});
    const file = existingFile ?? path.join(this.dir, `${Date.now()}-${record.opId}.json`);
    const temp = path.join(this.dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
    const handle = await fs.open(temp, "wx");
    try {
      await handle.writeFile(JSON.stringify(record, null, 2), "utf8");
      // Flush the record before the rename so a power loss cannot leave a
      // zero-length or stale file that hides an unfinished operation.
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fs.rm(temp, {force: true}).catch(() => undefined);
      throw error;
    }
    await handle.close();
    await withRetry(() => fs.rename(temp, file));
    if (process.platform !== "win32") {
      try {
        const directory = await fs.open(this.dir, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      } catch {
        // Directory fsync is not supported on every filesystem.
      }
    }
  }

  private async prune(): Promise<void> {
    const records = await this.listStored();
    const terminal = records
      .filter(({record}) => isTerminal(record.phase))
      .sort((left, right) => right.record.startedAt.localeCompare(left.record.startedAt));
    for (const {file} of terminal.slice(RETENTION)) {
      await fs.rm(file, {force: true});
    }
  }
}
