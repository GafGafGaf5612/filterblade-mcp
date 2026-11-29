import {createHash} from "node:crypto";

function serialize(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) return "null";
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "undefined":
      return "null";
    case "bigint":
      return JSON.stringify(value.toString());
    case "object": {
      if (value instanceof Date) return JSON.stringify(value.toISOString());
      if (Array.isArray(value)) {
        if (seen.has(value)) throw new Error("CANONICALIZE_CIRCULAR");
        seen.add(value);
        const out = "[" + value.map((item) => serialize(item, seen)).join(",") + "]";
        seen.delete(value);
        return out;
      }
      const object = value as Record<string, unknown>;
      if (seen.has(object)) throw new Error("CANONICALIZE_CIRCULAR");
      seen.add(object);
      const keys = Object.keys(object).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const item = object[key];
        if (item === undefined) continue;
        parts.push(JSON.stringify(key) + ":" + serialize(item, seen));
      }
      seen.delete(object);
      return "{" + parts.join(",") + "}";
    }
    default:
      return "null";
  }
}

export function canonicalize(value: unknown): string {
  return serialize(value, new WeakSet());
}

export function revisionOf(value: unknown): string {
  return "sha256:" + createHash("sha256").update(canonicalize(value)).digest("hex");
}
