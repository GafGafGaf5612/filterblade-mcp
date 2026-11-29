import {readFile} from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import type {ExportFile} from "./exporter.js";

export const GOLDEN_SAVE_STATE = path.join("tests", "fixtures", "start.filterBladeSaveFile");
export const GOLDEN_BASE_NAME = "asdasdascxzc";

export const GOLDEN_FILE_NAMES = [
  "asdasdascxzc_0_Soft.filter",
  "asdasdascxzc_1_Regular.filter",
  "asdasdascxzc_2_Semi-Strict.filter",
  "asdasdascxzc_3_Strict.filter",
  "asdasdascxzc_4_Very Strict.filter",
  "asdasdascxzc_5_Uber Strict.filter",
  "asdasdascxzc_6_Uber Plus Strict.filter",
];

export type SelfTestResult = {
  ok: boolean;
  fingerprint: string;
  exportedHashes: string[];
  expectedHashes: string[];
  restored: boolean;
  goldenCompared?: boolean;
  warnings?: string[];
  reason?: string;
};

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function isSaveState(value: unknown): value is Record<string, unknown> {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as {saveStateContent?: unknown}).saveStateContent === "string"
  );
}

export async function expectedGoldenHashes(projectRoot: string): Promise<string[]> {
  const dir = path.join(projectRoot, "tests", "fixtures", "expected");
  return Promise.all(
    GOLDEN_FILE_NAMES.map(async (name) => sha256Hex(await readFile(path.join(dir, name)))),
  );
}

export function compareGoldenFiles(
  files: ExportFile[],
  expectedHashes: string[],
): {ok: boolean; exportedHashes: string[]; expectedHashes: string[]} {
  const ordered = [...files].sort((left, right) => left.index - right.index);
  const exportedHashes = ordered.map((file) => file.sha256);
  const ok =
    exportedHashes.length === expectedHashes.length &&
    exportedHashes.every((hash, index) => hash === expectedHashes[index]);
  return {ok, exportedHashes, expectedHashes};
}
