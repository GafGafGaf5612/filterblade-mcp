export const BRIDGE_VERSION = 1;

export const BRIDGE_SOURCE = String.raw`
(() => {
  const expectedIdents = [
    "SetTextColor", "SetBorderColor", "SetBackgroundColor", "SetFontSize",
    "PlayAlertSound", "ShowHide", "MinimapIcon", "PlayEffect",
    "DisableDropSound", "UsedEntryStyleCombi"
  ];

  function app() {
    return typeof gFilterBlade !== "undefined" ? gFilterBlade : null;
  }

  function filterVersion() {
    try {
      return typeof getCurrentFilterVersion === "function" ? getCurrentFilterVersion() : null;
    } catch {
      return null;
    }
  }

  function canonicalJson(value) {
    if (value === null) return "null";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "undefined") return "null";
    if (typeof value === "bigint") return JSON.stringify(value.toString());
    if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
    if (typeof value === "object") {
      const keys = Object.keys(value).sort();
      const parts = [];
      for (const key of keys) {
        if (value[key] === undefined) continue;
        parts.push(JSON.stringify(key) + ":" + canonicalJson(value[key]));
      }
      return "{" + parts.join(",") + "}";
    }
    return "null";
  }

  async function sha256(text) {
    const data = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return "sha256:" + Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function color(value) {
    if (!Array.isArray(value) || value.length < 3) return null;
    const [r, g, b, a] = value;
    if (a == null || Number(a) === 255) return "rgb(" + r + ", " + g + ", " + b + ")";
    return "rgba(" + r + ", " + g + ", " + b + ", " + (Number(a) / 255) + ")";
  }

  function styleOf(entry) {
    const fontSize = entry.getDynamicValue("SetFontSize");
    return {
      textColor: color(entry.getDynamicValue("SetTextColor")),
      borderColor: color(entry.getDynamicValue("SetBorderColor")),
      backgroundColor: color(entry.getDynamicValue("SetBackgroundColor")),
      fontSize: fontSize == null || fontSize === "" ? null : Number(fontSize)
    };
  }

  function hasDelta(entry) {
    const idents = typeof entry.getAppearanceIdents === "function" ? entry.getAppearanceIdents() : [];
    return idents.some((ident) => entry.isValueChanged && entry.isValueChanged(ident).isChanged_SaveState) ||
      !!entry.isValueChanged && !!entry.isValueChanged("ShowHide").isChanged_SaveState;
  }

  function entryFor(id) {
    const f = app();
    const item = f && f.loggedGlobals ? f.loggedGlobals.OptionBasedItems[id] : null;
    const entry = item && typeof FilterSearch !== "undefined" ? FilterSearch.getEntryByItem_Default(item) : null;
    return {item, entry};
  }

  const bridge = {
    version: 1,

    async status() {
      const f = app();
      const save = f.changeStorage.getAutoSave();
      const current = f.fileSelectionHandler.getCurrentFilterObject();
      return {
        loggedIn: typeof PoeOAuthUtils !== "undefined" && PoeOAuthUtils.isLoggedIn(),
        userName: typeof PoeOAuthUtils !== "undefined" ? (PoeOAuthUtils.userName ?? null) : null,
        filterName: current.filterBranch.name,
        strictness: current.strictness.name,
        style: current.style.name,
        changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
        revision: await sha256(canonicalJson(save)),
        appVersion: f.aversion ?? null,
        filterVersion: filterVersion(),
        optionFileVersion: f.loggedGlobals ? (f.loggedGlobals.OptionFileVersion ?? null) : null
      };
    },

    listRules(filter) {
      const options = app().loggedGlobals.OptionBasedItems;
      const query = filter && filter.query ? String(filter.query).toLowerCase() : null;
      let rules = [];
      for (const [id, item] of Object.entries(options)) {
        const entry = FilterSearch.getEntryByItem_Default(item);
        if (!entry) continue;
        const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
        rules.push({
          id,
          itemTag: tag,
          entryId: entry.entryId,
          name: entry.getDisplayName(),
          type: entry.tierTagType,
          tier: entry.tierTagTier,
          showHide: entry.getDynamicValue("ShowHide"),
          activeAtCurrentStrictness: entry.isActive_ForUser(),
          inactiveReason: entry.getStrictnessInfo() || null,
          hasDelta: hasDelta(entry),
          style: styleOf(entry)
        });
      }
      if (query) rules = rules.filter((rule) => (rule.name + " " + rule.itemTag).toLowerCase().includes(query));
      if (filter && filter.type) rules = rules.filter((rule) => rule.type === filter.type);
      if (filter && filter.tier) rules = rules.filter((rule) => rule.tier === filter.tier);
      if (filter && filter.activeOnly) rules = rules.filter((rule) => rule.activeAtCurrentStrictness);
      if (filter && filter.hasDelta) rules = rules.filter((rule) => rule.hasDelta);
      rules.sort((a, b) => a.name.localeCompare(b.name));
      const offset = filter && filter.cursor ? Number(filter.cursor) : 0;
      const limit = Math.max(1, Math.min(filter && filter.limit ? Number(filter.limit) : 50, 100));
      const page = rules.slice(offset, offset + limit);
      return {rules: page, nextCursor: offset + limit < rules.length ? String(offset + limit) : null};
    },

    getRule(id) {
      const {item, entry} = entryFor(id);
      if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id}}};
      const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
      const idents = entry.getIdentList();
      const conditions = idents.map((ident) => {
        if (typeof ident !== "string") return ident;
        return {
          ident,
          operator: entry.get_Opera ? entry.get_Opera(ident) : "==",
          value: entry.getDynamicValue(ident)
        };
      });
      return {
        id,
        itemTag: tag,
        entryId: entry.entryId,
        name: entry.getDisplayName(),
        type: entry.tierTagType,
        tier: entry.tierTagTier,
        showHide: entry.getDynamicValue("ShowHide"),
        activeAtCurrentStrictness: entry.isActive_ForUser(),
        inactiveReason: entry.getStrictnessInfo() || null,
        hasDelta: hasDelta(entry),
        style: styleOf(entry),
        baseStyle: styleOf(entry),
        conditions,
        raw: entry.compileFullText(false, "filter"),
        delta: []
      };
    },

    openRule(id) {
      const {item, entry} = entryFor(id);
      if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id}}};
      app().customizeTree.jumpToEntry(entry, item);
      return {ok: true};
    },

    async setStrictness(level) {
      const f = app();
      const levels = f.fileSelectionHandler.getCurrentFilterObject().filterBranch.strictnessLevels;
      const target = levels.find((candidate) => candidate.name === level);
      if (!target) return {error: {code: "STRICTNESS_NOT_FOUND", details: {level, levels: levels.map((candidate) => candidate.name)}}};
      await f.fileSelectionHandler.selectFilter("strictness", target);
      return {ok: true, strictness: level, levels: levels.map((candidate) => candidate.name)};
    },

    selfCheck() {
      const missing = [];
      const f = app();
      if (!f) missing.push("gFilterBlade");
      if (!f || !f.isLoaded) missing.push("gFilterBlade.isLoaded");
      if (!f || !f.fileSelectionHandler) missing.push("gFilterBlade.fileSelectionHandler");
      if (!f || !f.changeStorage) missing.push("gFilterBlade.changeStorage");
      if (!f || !f.filterData) missing.push("gFilterBlade.filterData");
      if (!f || !f.downloadScreen) missing.push("gFilterBlade.downloadScreen");
      if (typeof FilterSearch === "undefined") missing.push("FilterSearch");
      if (typeof FilterSearch !== "undefined" && typeof FilterSearch.getEntryByItem_Default !== "function") {
        missing.push("FilterSearch.getEntryByItem_Default");
      }
      if (typeof VisualEditor === "undefined") missing.push("VisualEditor");
      if (typeof VisualEditor !== "undefined") {
        if (!Array.isArray(VisualEditor.indexToFilterIdentifier) ||
            VisualEditor.indexToFilterIdentifier.length !== expectedIdents.length ||
            expectedIdents.some((ident) => !VisualEditor.indexToFilterIdentifier.includes(ident))) {
          missing.push("VisualEditor.indexToFilterIdentifier");
        }
      }
      if (!f || !f.loggedGlobals || !f.loggedGlobals.OptionBasedItems) {
        missing.push("gFilterBlade.loggedGlobals.OptionBasedItems");
      }
      if (typeof getCurrentFilterVersion !== "function") missing.push("getCurrentFilterVersion");
      return {
        ok: missing.length === 0,
        missing,
        appVersion: f ? (f.aversion ?? null) : null,
        filterVersion: filterVersion(),
        optionFileVersion: f && f.loggedGlobals ? (f.loggedGlobals.OptionFileVersion ?? null) : null
      };
    },

    fingerprint() {
      const check = this.selfCheck();
      return {
        appVersion: check.appVersion,
        filterVersion: check.filterVersion,
        optionFileVersion: check.optionFileVersion,
        indexToFilterIdentifier: typeof VisualEditor !== "undefined" ? VisualEditor.indexToFilterIdentifier : []
      };
    }
  };

  window.__fbBridge_v1 = bridge;
})();
`;
