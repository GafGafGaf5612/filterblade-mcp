import fs from "node:fs";
import path from "node:path";

export class PathOutsideProjectError extends Error {
  constructor(public readonly projectRoot: string, public readonly candidate: string) {
    super(`PATH_OUTSIDE_PROJECT: ${candidate} is outside ${projectRoot}`);
    this.name = "PathOutsideProjectError";
  }
}

function nearestExistingParent(target: string): string {
  let current = path.dirname(target);
  for (;;) {
    try {
      if (fs.existsSync(current)) return fs.realpathSync.native(current);
    } catch {
      // keep walking up; an unreadable parent is not proof of confinement
    }
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

export function assertInsideProject(projectRoot: string, candidate: string): string {
  if (candidate.includes("\0")) throw new PathOutsideProjectError(projectRoot, candidate);

  const root = path.resolve(projectRoot);
  const resolved = path.resolve(root, candidate);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new PathOutsideProjectError(projectRoot, candidate);
  }
  if (resolved === root) return resolved;

  // Best-effort symlink check on the nearest existing parent. This does not
  // prove anything about a file that does not exist yet, but it catches the
  // common case where a parent directory is a junction to somewhere else.
  if (fs.existsSync(root)) {
    const realRoot = fs.realpathSync.native(root);
    const realTarget = fs.existsSync(resolved)
      ? fs.realpathSync.native(resolved)
      : nearestExistingParent(resolved);
    const realRelative = path.relative(realRoot, realTarget);
    if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
      throw new PathOutsideProjectError(projectRoot, candidate);
    }
  }

  return resolved;
}
