export type LocatorName = "gFilterBlade" | "FilterSearch" | "VisualEditor" | "OptionBasedItems";

export type LocatorResult = {
  path: string;
  strategy: "exact" | "structural";
  value: unknown;
};

type Page = Record<string, unknown>;

function asObject(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function hasMethods(value: unknown, methods: string[]): boolean {
  const object = asObject(value);
  return object != null && methods.every((method) => typeof object[method] === "function");
}

function exact(name: LocatorName, page: Page): {path: string; value: unknown} | null {
  if (name === "OptionBasedItems") {
    const app = asObject(page.gFilterBlade);
    const logged = asObject(app?.loggedGlobals);
    if (logged?.OptionBasedItems != null) {
      return {path: "gFilterBlade.loggedGlobals.OptionBasedItems", value: logged.OptionBasedItems};
    }
    return null;
  }
  const value = page[name];
  return value == null ? null : {path: name, value};
}

function structural(name: LocatorName, page: Page): {path: string; value: unknown} | null {
  for (const [key, value] of Object.entries(page)) {
    if (name === "FilterSearch" && hasMethods(value, ["getEntryByItem_Default", "getEntryByTagId"])) {
      return {path: key, value};
    }
    if (name === "gFilterBlade" && hasMethods(value, ["getGameType"]) && asObject(asObject(value)?.filterData)) {
      return {path: key, value};
    }
    if (name === "VisualEditor" && typeof value === "function" && Array.isArray((value as {indexToFilterIdentifier?: unknown}).indexToFilterIdentifier)) {
      return {path: key, value};
    }
    if (name === "OptionBasedItems") {
      const object = asObject(value);
      if (object && Object.values(object).some((item) => asObject(item)?.utilStats != null)) {
        return {path: key, value};
      }
    }
  }
  return null;
}

export function resolveLocator(name: LocatorName, page: unknown): LocatorResult {
  const object = asObject(page);
  if (!object) throw new Error(`LOCATOR_FAILED:${name}`);
  const found = exact(name, object);
  if (found) return {...found, strategy: "exact"};
  const fallback = structural(name, object);
  if (fallback) return {...fallback, strategy: "structural"};
  throw new Error(`LOCATOR_FAILED:${name}`);
}
