export const EMPTY_EXPORT_NAME = "EMPTY_EXPORT_NAME";

export type ExportNameInput = {
  name?: string;
  displayName?: string;
  filterName?: string;
  branchName?: string;
};

function usable(value: string | undefined, excludeUntitled = true): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (excludeUntitled && trimmed.toLowerCase() === "untitled filter") return null;
  return trimmed;
}

function sanitize(value: string): string {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[.\s_]+|[.\s_]+$/g, "")
    .slice(0, 80)
    .replace(/[.\s_]+$/g, "");
}

export function sanitizeFileComponent(value: string, fallback = "filter"): string {
  const sanitized = sanitize(value);
  return sanitized.length > 0 ? sanitized : fallback;
}

export function exportBaseName(input: ExportNameInput): string {
  const chosen =
    usable(input.name, false) ??
    usable(input.displayName) ??
    usable(input.filterName) ??
    usable(input.branchName);

  if (chosen == null) throw new Error(EMPTY_EXPORT_NAME);

  const sanitized = sanitize(chosen);
  if (sanitized.length === 0) throw new Error(EMPTY_EXPORT_NAME);
  return sanitized;
}
