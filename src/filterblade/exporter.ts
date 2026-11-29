import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {assertInsideProject} from "../core/paths.js";
import {exportBaseName, sanitizeFileComponent} from "../core/naming.js";
import {revisionOf} from "../core/revision.js";

export type ExportInput = {outDir?: string; name?: string};

export type ExportFile = {
  index: number;
  path: string;
  bytes: number;
  sha256: string;
  strictness: string;
};

export type ExportResult = {
  outDir: string;
  files: ExportFile[];
  manifestPath: string;
  baseName: string;
  revision: string;
};

export type VariantSource = {
  files: Array<{index: number; strictness: string; text: string}>;
  saveState: unknown;
  branchName?: string;
  versions: {app: string | null; filter: string | null; optionFile: string | null};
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

async function writeTextAtomic(filePath: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), {recursive: true});
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(temp, text, "utf8");
  await withRetry(() => fs.rename(temp, filePath));
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function parsedContent(saveState: unknown): Record<string, unknown> {
  if (saveState == null || typeof saveState !== "object") return {};
  const raw = (saveState as {saveStateContent?: unknown}).saveStateContent;
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed != null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function exportVariants(
  projectRoot: string,
  source: VariantSource,
  input: ExportInput = {},
): Promise<ExportResult> {
  const saveState = source.saveState;
  const content = parsedContent(saveState);
  const baseName = exportBaseName({
    ...(input.name ? {name: input.name} : {}),
    ...(typeof (saveState as {display_name?: unknown})?.display_name === "string"
      ? {displayName: (saveState as {display_name: string}).display_name}
      : {}),
    ...(typeof content.filterName === "string" ? {filterName: content.filterName} : {}),
    ...(typeof source.branchName === "string" ? {branchName: source.branchName} : {}),
  });

  const outDir = assertInsideProject(projectRoot, input.outDir ?? "filters");
  const files: ExportFile[] = [];
  for (const variant of source.files) {
    const index = Number(variant.index);
    if (!Number.isInteger(index) || index < 0 || index > 999) throw new Error("EXPORT_INDEX_INVALID");
    const strictness = sanitizeFileComponent(String(variant.strictness), `level-${index}`);
    const fileName = `${sanitizeFileComponent(baseName, "filter")}_${index}_${strictness}.filter`;
    const filePath = assertInsideProject(projectRoot, path.join(outDir, fileName));
    if (path.dirname(filePath) !== outDir) throw new Error("EXPORT_PATH_ESCAPE");
    await writeTextAtomic(filePath, variant.text);
    files.push({
      index,
      path: filePath,
      bytes: Buffer.byteLength(variant.text, "utf8"),
      sha256: sha256(variant.text),
      strictness,
    });
  }

  const revision = revisionOf(saveState);
  const manifestPath = path.join(outDir, "manifest.json");
  const manifest = {
    toolVersion: process.env.npm_package_version ?? "0.1.0",
    generatedAt: new Date().toISOString(),
    baseName,
    revision,
    appVersion: source.versions.app,
    filterVersion: source.versions.filter,
    optionFileVersion: source.versions.optionFile,
    files: files.map((file) => ({
      index: file.index,
      name: path.basename(file.path),
      bytes: file.bytes,
      sha256: file.sha256,
      strictness: file.strictness,
    })),
  };
  await writeTextAtomic(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  return {outDir, files, manifestPath, baseName, revision};
}
