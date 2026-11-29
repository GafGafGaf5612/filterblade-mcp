export const EMPTY_EXPORT_NAME = "EMPTY_EXPORT_NAME";

export type ExportNameInput = {
  name?: string;
  displayName?: string;
  filterName?: string;
  branchName?: string;
};

function usable(value: string | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.toLowerCase() === "untitled filter") return null;
  return trimmed;
}

export function exportBaseName(input: ExportNameInput): string {
  const chosen =
    usable(input.name) ??
    usable(input.displayName) ??
    usable(input.filterName) ??
    usable(input.branchName);

  if (chosen == null) throw new Error(EMPTY_EXPORT_NAME);

  const sanitized = chosen
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[\s_]+|[\s_]+$/g, "")
    .slice(0, 80)
    .replace(/[\s_]+$/g, "");

  if (sanitized.length === 0) throw new Error(EMPTY_EXPORT_NAME);
  return sanitized;
}
