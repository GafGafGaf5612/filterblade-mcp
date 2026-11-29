import fs from "node:fs/promises";
import path from "node:path";

export type ParsedSaveState = {
  raw: string;
  outer: Record<string, unknown>;
  content: Record<string, unknown>;
};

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

function invalid(message: string): Error {
  return new Error(`STATE_INVALID: ${message}`);
}

export function parseSaveState(raw: string): ParsedSaveState {
  let outer: unknown;
  try {
    outer = JSON.parse(raw);
  } catch {
    throw invalid("outer JSON is malformed");
  }
  if (outer == null || typeof outer !== "object" || Array.isArray(outer)) {
    throw invalid("outer value is not an object");
  }
  const record = outer as Record<string, unknown>;
  if (typeof record.saveStateContent !== "string") throw invalid("saveStateContent is missing or not a string");
  let content: unknown;
  try {
    content = JSON.parse(record.saveStateContent);
  } catch {
    throw invalid("saveStateContent is not valid JSON");
  }
  if (content == null || typeof content !== "object" || Array.isArray(content)) {
    throw invalid("saveStateContent is not an object");
  }
  return {raw, outer: record, content: content as Record<string, unknown>};
}

export async function readSaveStateFile(filePath: string): Promise<ParsedSaveState> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch {
    throw invalid(`cannot read ${filePath}`);
  }
  return parseSaveState(raw);
}

export async function writeSaveStateFile(filePath: string, state: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), {recursive: true});
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(temp, JSON.stringify(state, null, 2), "utf8");
  await withRetry(() => fs.rename(temp, filePath));
}

export function saveStateFilterVersion(parsed: ParsedSaveState): string | null {
  const metaData = parsed.content.metaData;
  if (metaData == null || typeof metaData !== "object") return null;
  const value = (metaData as Record<string, unknown>).filterVersion;
  return typeof value === "string" ? value : null;
}

export function saveStateChangeCount(parsed: ParsedSaveState): number {
  const groups = parsed.content.changeGroups;
  if (!Array.isArray(groups)) return 0;
  let count = 0;
  for (const group of groups) {
    if (group == null || typeof group !== "object") continue;
    const changes = (group as Record<string, unknown>).groupChanges;
    if (Array.isArray(changes)) count += changes.length;
  }
  return count;
}
