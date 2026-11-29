// Bump both values for every bridge-source change; a live tab keeps the old
// bridge until the version check fails and reinstalls it.
export const BRIDGE_VERSION = 17;
export const BRIDGE_GLOBAL = "__fbBridge_v17";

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

  async function withOperation(opId, run) {
    const id = opId ? String(opId) : null;
    if (id) window.__fbOperation = {busy: true, opId: id};
    try {
      return await run();
    } finally {
      if (id) window.__fbOperation = {busy: false, opId: id};
    }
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
    if (typeof value === "string") return value;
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

  function safeDynamic(entry, ident, index = 1, fallback = null) {
    try {
      if (!entry || typeof entry.getDynamicValue !== "function") return fallback;
      const value = entry.getDynamicValue(ident, false, index);
      return value === undefined ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function displayNameOf(entry) {
    if (entry && typeof entry.getDisplayName === "function") {
      return String(entry.getDisplayName() || "");
    }
    return "";
  }

  function entryKind(entry) {
    const id = String(entry && entry.entryId != null ? entry.entryId : "");
    if (id === "") return "unknown";
    if (id.startsWith("comment:")) return "comment";
    if (id.startsWith("filler:")) return "filler";
    if (/^c\d/.test(id)) return "section";
    if (/NewTier/.test(id)) return "tier";
    if (id.startsWith("?")) return "custom";
    return "catalog";
  }

  function normalizeSound(value) {
    if (value == null || value === false) return null;
    if (!Array.isArray(value) || value.length < 2) return null;
    const ident = value[0];
    const payload = value[1];
    if (typeof ident !== "string" || !Array.isArray(payload) || payload.length < 2) return null;
    const id = payload[0];
    const volume = payload[1];
    if (id == null || volume == null) return null;
    return {ident, id: String(id), volume: Number(volume)};
  }

  function normalizeEffect(value) {
    if (value == null || value === false) return null;
    if (!Array.isArray(value) || value.length === 0 || value[0] == null) return null;
    return {color: String(value[0]), temp: value[1] === "Temp"};
  }

  function normalizeMinimap(value) {
    if (value == null || value === false) return null;
    if (!Array.isArray(value) || value.length < 3) return null;
    const [size, color, shape] = value;
    if (size == null || color == null || shape == null) return null;
    return {size: Number(size), color: String(color), shape: String(shape)};
  }

  function targetMap(save) {
    const map = new Map();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        if (change.changeType !== "conditional") continue;
        const value = change.changeValue || {};
        const ident = value.identifier && value.identifier.identifier ? value.identifier.identifier : value.identifier;
        if (ident !== "Target" || value.entryId == null) continue;
        const waypoint = value.newValue && value.newValue.waypointId;
        map.set(String(value.entryId), typeof waypoint === "string" ? waypoint : null);
      }
    }
    return map;
  }

  function sectionMap(entries, targets) {
    const map = new Map();
    let current = null;
    for (const entry of entries) {
      const entryId = String(entry && entry.entryId != null ? entry.entryId : "");
      const kind = entryKind(entry);
      if (kind === "section") {
        current = entryId;
        map.set(entryId, entryId);
        continue;
      }
      const target = targets.get(entryId);
      map.set(entryId, target != null ? target : current);
    }
    return map;
  }

  function styleComboOf(entry) {
    try {
      const styles = app() && app().filterData ? app().filterData.filterEntryStyles : null;
      if (!styles || typeof styles.getStyleByEntry !== "function") return null;
      const style = styles.getStyleByEntry(entry);
      return style && style.id ? String(style.id) : null;
    } catch (error) {
      return null;
    }
  }

  function capabilitiesOf(kind) {
    if (kind === "catalog" || kind === "custom" || kind === "tier") {
      return [
        "style.textColor", "style.borderColor", "style.backgroundColor", "style.fontSize",
        "visibility", "sound", "effect", "minimap", "disableDropSound", "styleCombo"
      ];
    }
    return ["read"];
  }

  function entrySummary(entry, order, deltas, sections) {
    const entryId = String(entry && entry.entryId != null ? entry.entryId : "");
    const name = displayNameOf(entry);
    const kind = entryKind(entry);
    const type = entry && entry.tierTagType != null ? String(entry.tierTagType) : "";
    const tier = entry && entry.tierTagTier != null ? String(entry.tierTagTier) : "";
    const itemTag = type ? type + ";" + tier : "";
    const priorityValue = entry && entry.priorityIndex != null
      ? entry.priorityIndex
      : (entry && typeof entry.getPriorityIndex === "function" ? entry.getPriorityIndex() : null);
    const disableDropSound = safeDynamic(entry, "DisableDropSound");
    const namedDelta = kind === "catalog" && ((name && deltas.has(name)) || (itemTag && deltas.has(itemTag)));
    return {
      entryId,
      name,
      kind,
      conditional: !!(entry && entry.conditional),
      active: entry && typeof entry.isActive_ForUser === "function" ? !!entry.isActive_ForUser() : !!(entry && entry.active),
      priority: priorityValue == null ? null : priorityValue,
      section: sections.get(entryId) ?? null,
      itemTag,
      type,
      tier,
      hasDelta: deltas.has(entryId) || !!namedDelta || hasDelta(entry),
      inactiveReason: entry && typeof entry.getStrictnessInfo === "function" ? (entry.getStrictnessInfo() || null) : null,
      capabilities: capabilitiesOf(kind),
      showHide: safeDynamic(entry, "ShowHide"),
      style: styleOf(entry),
      styleCombo: styleComboOf(entry),
      sound: normalizeSound(safeDynamic(entry, "PlayAlertSound")),
      effect: normalizeEffect(safeDynamic(entry, "PlayEffect")),
      minimap: normalizeMinimap(safeDynamic(entry, "MinimapIcon")),
      disableDropSound: disableDropSound === true ? true : null,
      order
    };
  }

  function identName(value) {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      const candidate = value.ident != null ? value.ident : value.identifier;
      return typeof candidate === "string" ? candidate : null;
    }
    return null;
  }

  function entryConditions(entry) {
    const appearances = new Set(typeof entry.getAppearanceIdents === "function" ? entry.getAppearanceIdents() : []);
    const idents = typeof entry.getIdentList === "function" ? entry.getIdentList() : [];
    const counts = new Map();
    const conditions = [];
    for (const rawIdent of idents) {
      const name = identName(rawIdent);
      if (!name || name === "Show" || name === "Hide" || name === "ShowHide" || appearances.has(name)) continue;
      const occurrence = (counts.get(name) || 0) + 1;
      counts.set(name, occurrence);
      conditions.push({
        ident: name,
        operator: entry.get_Opera ? entry.get_Opera(name, false, occurrence) : "==",
        value: safeDynamic(entry, name, occurrence)
      });
    }
    return conditions;
  }

  function entryFor(id) {
    const f = app();
    const item = f && f.loggedGlobals ? f.loggedGlobals.OptionBasedItems[id] : null;
    const entry = item && typeof FilterSearch !== "undefined" ? FilterSearch.getEntryByItem_Default(item) : null;
    return {item, entry};
  }

  function randomName(length) {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";
    for (let i = 0; i < length; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    return out;
  }

  function parseContent(save) {
    try {
      return JSON.parse(save.saveStateContent);
    } catch {
      return null;
    }
  }

  function changeRuleNames(value) {
    const names = [];
    const items = value && Array.isArray(value.items) ? value.items : [];
    for (const item of items) {
      if (!item || !item.utilStats) continue;
      if (item.utilStats.cName) names.push(String(item.utilStats.cName));
      if (item.utilStats.itemTag && item.utilStats.itemTag.value) names.push(String(item.utilStats.itemTag.value));
    }
    return names.length > 0 ? names : ["global"];
  }

  function deltaKeys(save) {
    const keys = new Set();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        const value = change.changeValue || {};
        if (value.entryId != null) keys.add(String(value.entryId));
        for (const name of changeRuleNames(value)) keys.add(name);
      }
    }
    return keys;
  }

  function changeMap(save) {
    const map = new Map();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        const value = change.changeValue;
        if (!value) continue;
        const ident = value.identifier && value.identifier.identifier ? value.identifier.identifier : value.identifier;
        const item = value.items && value.items[0];
        const ruleId = item && item.utilStats
          ? (item.utilStats.cName || (item.utilStats.itemTag && item.utilStats.itemTag.value) || "unknown")
          : "global";
        map.set(ruleId + "|" + ident, value.newValue);
      }
    }
    return map;
  }

  function normalizeColor(value) {
    if (typeof value !== "string") return value;
    const match = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
    if (!match) return value;
    let digits = match[1];
    if (digits.length === 3 || digits.length === 4) {
      digits = digits.split("").map((char) => char + char).join("");
    }
    if (digits.length !== 6 && digits.length !== 8) return value;
    const red = parseInt(digits.slice(0, 2), 16);
    const green = parseInt(digits.slice(2, 4), 16);
    const blue = parseInt(digits.slice(4, 6), 16);
    const alpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return alpha === 1
      ? "rgb(" + red + ", " + green + ", " + blue + ")"
      : "rgba(" + red + ", " + green + ", " + blue + ", " + Number(alpha.toFixed(3)) + ")";
  }

  function friendlyProperty(ident) {
    return {
      SetTextColor: "textColor",
      SetBorderColor: "borderColor",
      SetBackgroundColor: "backgroundColor",
      SetFontSize: "fontSize",
      ShowHide: "visibility"
    }[ident] || ident;
  }

  function diffChanges(before, after, effectiveBefore) {
    const beforeMap = changeMap(before);
    const afterMap = changeMap(after);
    const changes = [];
    for (const [key, value] of afterMap) {
      if (!beforeMap.has(key) || JSON.stringify(beforeMap.get(key)) !== JSON.stringify(value)) {
        const [ruleId, ident] = key.split("|");
        const from = beforeMap.has(key)
          ? beforeMap.get(key)
          : (effectiveBefore && effectiveBefore.has(key) ? effectiveBefore.get(key) : null);
        changes.push({ruleId, property: friendlyProperty(ident), identifier: ident, from, to: value});
      }
    }
    for (const [key, value] of beforeMap) {
      if (!afterMap.has(key)) {
        const [ruleId, ident] = key.split("|");
        changes.push({ruleId, property: friendlyProperty(ident), identifier: ident, from: value, to: null});
      }
    }
    return changes;
  }

  async function restoreState(raw) {
    const f = app();
    if (!f || !f.fileSelectionHandler || typeof f.fileSelectionHandler.handleCustomFile !== "function") {
      return {ok: false, message: "handleCustomFile is unavailable"};
    }
    try {
      if (f.changeStorage.setCurrentlyActiveSaveState) {
        f.changeStorage.setCurrentlyActiveSaveState(null);
      }
      await f.fileSelectionHandler.handleCustomFile(JSON.stringify(raw), "saveFile");
      const started = Date.now();
      while (Date.now() - started < 120000) {
        if (!f.changeStorage.isCurrentlyLoadingSaveState) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const restored = f.changeStorage.getAutoSave();
      let ok = false;
      try {
        ok = canonicalJson(JSON.parse(restored.saveStateContent)) === canonicalJson(JSON.parse(raw.saveStateContent));
      } catch {
        ok = false;
      }
      return {ok, message: ok ? null : "restored content does not match the pre-edit state"};
    } catch (error) {
      return {ok: false, message: String(error && error.stack ? error.stack : error)};
    }
  }

  const bridge = {
    version: ${BRIDGE_VERSION},

    getState() {
      return app().changeStorage.getAutoSave();
    },

    saveState() {
      return app().changeStorage.getAutoSave();
    },

    async loadState(json, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        if (expectedRevision != null) {
          const currentRevision = await sha256(canonicalJson(f.changeStorage.getAutoSave()));
          if (currentRevision !== expectedRevision) {
            return {error: {code: "STATE_CHANGED", details: {currentRevision}}};
          }
        }
        try {
          if (f.changeStorage.setCurrentlyActiveSaveState) {
            f.changeStorage.setCurrentlyActiveSaveState(null);
          }
          await f.fileSelectionHandler.handleCustomFile(json, "saveFile");
        } catch (error) {
          return {error: {code: "STATE_INVALID", message: String(error && error.message ? error.message : error)}};
        }
        const started = Date.now();
        while (Date.now() - started < 120000) {
          if (!f.changeStorage.isCurrentlyLoadingSaveState) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const save = f.changeStorage.getAutoSave();
        return {
          revision: await sha256(canonicalJson(save)),
          changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
          saveState: save
        };
      });
    },

    async applyEdits(edits, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      if (!before) return {error: {code: "STATE_INVALID", message: "no autosave"}};
      const beforeRevision = await sha256(canonicalJson(before));
      if (options.expectedRevision !== beforeRevision) {
        return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
      }

      const planned = [];
      for (const edit of edits) {
        const {item, entry} = entryFor(edit.id);
        if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id: edit.id}}};
        if (!entry.isActive_ForUser() && !options.allowInactive) {
          return {error: {code: "RULE_INACTIVE", details: {id: edit.id, reason: entry.getStrictnessInfo()}}};
        }
        planned.push({edit, item, entry});
      }

      const effectiveBefore = new Map();
      for (const {edit, item, entry} of planned) {
        const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
        const style = styleOf(entry);
        const values = {
          SetTextColor: style.textColor,
          SetBorderColor: style.borderColor,
          SetBackgroundColor: style.backgroundColor,
          SetFontSize: style.fontSize,
          ShowHide: entry.getDynamicValue("ShowHide")
        };
        const names = [edit.id, tag, item.utilStats && item.utilStats.cName].filter(Boolean);
        for (const name of names) {
          for (const [ident, value] of Object.entries(values)) {
            effectiveBefore.set(name + "|" + ident, value);
          }
        }
      }

      const allowed = new Set();
      try {
        for (const {edit, item, entry} of planned) {
          const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
          const ve = new VisualEditor(entry, [item], "");
          ve.getValuesFromFilterEntry();
          if (edit.style && edit.style.textColor) {
            await ve.set_Value(0, normalizeColor(edit.style.textColor));
            allowed.add(edit.id + "|textColor");
            allowed.add(tag + "|textColor");
          }
          if (edit.style && edit.style.borderColor) {
            await ve.set_Value(1, normalizeColor(edit.style.borderColor));
            allowed.add(edit.id + "|borderColor");
            allowed.add(tag + "|borderColor");
          }
          if (edit.style && edit.style.backgroundColor) {
            await ve.set_Value(2, normalizeColor(edit.style.backgroundColor));
            allowed.add(edit.id + "|backgroundColor");
            allowed.add(tag + "|backgroundColor");
          }
          if (edit.style && edit.style.fontSize != null) {
            await ve.set_Value(3, edit.style.fontSize);
            allowed.add(edit.id + "|fontSize");
            allowed.add(tag + "|fontSize");
          }
          if (edit.visibility) {
            await ve.set_Value(5, edit.visibility);
            allowed.add(edit.id + "|visibility");
            allowed.add(tag + "|visibility");
          }
        }
      } catch (error) {
        const restored = await restoreState(before);
        return {
          error: {
            code: restored.ok ? "EDIT_FAILED" : "ROLLBACK_FAILED",
            message: String(error && error.message ? error.message : error),
            details: {rolledBack: restored.ok, restoreError: restored.message}
          }
        };
      }

      const after = f.changeStorage.getAutoSave();
      const afterRevision = await sha256(canonicalJson(after));
      const changes = diffChanges(before, after, effectiveBefore);
      const unexpected = changes.filter((change) => !allowed.has(change.ruleId + "|" + change.property));
      if (unexpected.length > 0) {
        const restored = await restoreState(before);
        return {
          error: {
            code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
            details: {changes, unexpected, rolledBack: restored.ok, restoreError: restored.message}
          }
        };
      }
      if (options.dryRun) {
        const restored = await restoreState(before);
        if (!restored.ok) {
          return {error: {code: "ROLLBACK_FAILED", details: {stage: "dryRun", restoreError: restored.message}}};
        }
        const restoredSave = f.changeStorage.getAutoSave();
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(restoredSave)),
            changes,
            dryRun: true,
            saveState: restoredSave
          }
        };
      }
      return {data: {beforeRevision, revision: afterRevision, changes, dryRun: false, saveState: after}};
      } finally {
        if (opId) window.__fbOperation = {busy: false, opId};
      }
    },

    operationState() {
      return window.__fbOperation ?? {busy: false, opId: null};
    },

    async status() {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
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

    async revision() {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      return await sha256(canonicalJson(f.changeStorage.getAutoSave()));
    },

    async listEntries() {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const deltas = deltaKeys(save);
      const targets = targetMap(save);
      const sections = sectionMap(f.filterData.filterEntries, targets);
      const entries = f.filterData.filterEntries.map((entry, order) => entrySummary(entry, order, deltas, sections));
      return {revision, entries};
    },

    async getEntry(entryId) {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const entries = f.filterData.filterEntries;
      const order = entries.findIndex((entry) => String(entry && entry.entryId != null ? entry.entryId : "") === String(entryId));
      if (order < 0) return {error: {code: "ENTRY_NOT_FOUND", details: {entryId}}};
      const entry = entries[order];
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const targets = targetMap(save);
      const sections = sectionMap(entries, targets);
      const summary = entrySummary(entry, order, deltaKeys(save), sections);
      let raw = "";
      try {
        raw = typeof entry.compileFullText === "function" ? entry.compileFullText(false, "filter") : "";
      } catch (error) {
        raw = "";
      }
      return {...summary, revision, conditions: entryConditions(entry), raw};
    },

    listRules(filter) {
      const f = app();
      if (!f || !f.isLoaded || !f.loggedGlobals || !f.loggedGlobals.OptionBasedItems) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const options = f.loggedGlobals.OptionBasedItems;
      const query = filter && filter.query ? String(filter.query).toLowerCase() : null;
      const deltas = deltaKeys(f.changeStorage.getAutoSave());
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
          hasDelta: deltas.has(id) || deltas.has(tag) || hasDelta(entry),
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
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const {item, entry} = entryFor(id);
      if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id}}};
      const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
      const appearances = new Set(typeof entry.getAppearanceIdents === "function" ? entry.getAppearanceIdents() : []);
      const idents = entry.getIdentList();
      const conditions = idents
        .filter((ident) => typeof ident !== "string" || (ident !== "Show" && ident !== "ShowHide" && !appearances.has(ident)))
        .map((ident) => typeof ident !== "string" ? ident : ({
          ident,
          operator: entry.get_Opera ? entry.get_Opera(ident) : "==",
          value: entry.getDynamicValue(ident)
        }));
      const deltas = deltaKeys(f.changeStorage.getAutoSave());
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
        hasDelta: deltas.has(id) || deltas.has(tag) || hasDelta(entry),
        style: styleOf(entry),
        conditions,
        raw: entry.compileFullText(false, "filter")
      };
    },

    openRule(id) {
      const {item, entry} = entryFor(id);
      if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id}}};
      app().customizeTree.jumpToEntry(entry, item);
      return {ok: true};
    },

    async exportVariants(opId) {
      return withOperation(opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        const fh = f.fileSelectionHandler;
        const current = fh.getCurrentFilterObject();
        const initial = current.strictness;
        const levels = current.filterBranch.strictnessLevels;
        const files = [];
        try {
          for (let i = 0; i < levels.length; i++) {
            await fh.selectFilter("strictness", levels[i]);
            files.push({index: i, strictness: levels[i].name, text: f.filterData.compileFullText()});
          }
        } finally {
          await fh.selectFilter("strictness", initial);
        }
        return {
          files,
          saveState: f.changeStorage.getAutoSave(),
          branchName: current.filterBranch.name,
          versions: {
            app: f.aversion,
            filter: filterVersion(),
            optionFile: f.loggedGlobals ? (f.loggedGlobals.OptionFileVersion ?? null) : null
          }
        };
      });
    },

    myFiltersList() {
      const f = app();
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return Promise.resolve({error: {code: "NOT_LOGGED_IN"}});
      }
      return new Promise((resolve) => {
        BackendFacade.getAllProfileSaveStates(
          (payload) => {
            const list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.value) ? payload.value : []);
            resolve({
              filters: list
                .filter((state) => state && state.save_state_name && state.isNull !== true)
                .map((state) => ({
                  saveStateName: String(state.save_state_name),
                  displayName: String(state.display_name || state.save_state_name || ""),
                  iterationCount: Number(state.iteration_count) || 0,
                  dateModified: typeof state.date_modified === "number" ? state.date_modified : 0,
                  isPublic: !!state.is_public,
                  gameType: state.meta_json_string && state.meta_json_string.gameType
                    ? String(state.meta_json_string.gameType)
                    : String((state.meta_json_string && state.meta_json_string.lastGameType) || ""),
                  baseFilter: state.meta_json_string && state.meta_json_string.baseFilter
                    ? String(state.meta_json_string.baseFilter)
                    : "",
                  tags: Array.isArray(state.tags) ? state.tags : []
                }))
            });
          },
          (error, status) => resolve({error: {code: "MY_FILTERS_REQUEST_FAILED", details: {error: String(error), status}}}),
          PoeOAuthUtils.token,
          false
        );
      });
    },

    myFiltersGet(name) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return Promise.resolve({error: {code: "NOT_LOGGED_IN"}});
      }
      return new Promise((resolve) => {
        BackendFacade.getProfileSaveState(
          (state) => {
            if (typeof BackendFacade.receiveProfileSaveState === "function") {
              BackendFacade.receiveProfileSaveState(state);
            }
            resolve({saveState: state});
          },
          (error, status) => resolve({error: {code: "MY_FILTERS_NOT_FOUND", details: {name, error: String(error), status}}}),
          null,
          null,
          name,
          false,
          PoeOAuthUtils.token
        );
      });
    },

    async myFiltersLoad(name, expectedRevision) {
      const found = await this.myFiltersGet(name);
      if (found.error) return found;
      return this.loadState(JSON.stringify(found.saveState), expectedRevision);
    },

    async myFiltersSave(input, opId) {
      return withOperation(opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        const current = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        if (!current) return {error: {code: "STATE_INVALID", message: "no autosave"}};
        if (input.expectedRevision) {
          const currentRevision = await sha256(canonicalJson(current));
          if (currentRevision !== input.expectedRevision) {
            return {error: {code: "STATE_CHANGED", details: {currentRevision}}};
          }
        }
        const now = Date.now();
        const description = input.description || "";
        const tags = input.tags || [];
        let target;
        if (input.mode === "create") {
          target = Object.assign({}, current, {
            isNull: true,
            save_state_name: typeof randomString === "function" ? randomString(14, "aA#") : randomName(14),
            display_name: input.name,
            uuid: PoeOAuthUtils.uuid,
            user_name: PoeOAuthUtils.userName,
            tags: tags,
            is_public: input.isPublic ? 1 : 0,
            date_created: now,
            date_modified: now,
            iteration_count: 0,
            meta_json_string: Object.assign({}, current.meta_json_string, {saveStateDescription: description})
          });
        } else {
          const fresh = await this.myFiltersGet(input.saveStateName);
          if (fresh.error) return fresh;
          const existing = fresh.saveState;
          if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name: input.saveStateName}}};
          if (input.expectedIterationCount != null && existing.iteration_count !== input.expectedIterationCount) {
            return {error: {code: "CLOUD_CONFLICT", details: {expected: input.expectedIterationCount, actual: existing.iteration_count}}};
          }
          target = JSON.parse(JSON.stringify(existing));
          target.isNull = false;
          target.display_name = input.name || target.display_name;
          target.saveStateContent = current.saveStateContent;
          if (input.isPublic != null) target.is_public = input.isPublic ? 1 : 0;
          if (input.tags != null) target.tags = tags;
          target.date_modified = now;
          target.meta_json_string = Object.assign({}, target.meta_json_string);
          if (input.description != null) target.meta_json_string.saveStateDescription = description;
        }
        try {
          await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
        } catch (error) {
          return {error: {code: "MY_FILTERS_SAVE_FAILED", message: String(error && error.message ? error.message : error)}};
        }
        return {
          saveStateName: target.save_state_name,
          iterationCount: target.iteration_count,
          revision: await sha256(canonicalJson(current))
        };
      });
    },

    async myFiltersDelete(name, expectedIterationCount, confirm, opId) {
      return withOperation(opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        if (confirm !== "DELETE") return {error: {code: "CONFIRM_REQUIRED"}};
        const fresh = await this.myFiltersGet(name);
        if (fresh.error) return fresh;
        const existing = fresh.saveState;
        if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}};
        if (expectedIterationCount != null && existing.iteration_count !== expectedIterationCount) {
          return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}};
        }
        return new Promise((resolve) => {
          BackendFacade.deleteProfileSaveState(
            () => resolve({ok: true}),
            (error, status) => resolve({error: {code: "MY_FILTERS_DELETE_FAILED", details: {error: String(error), status}}}),
            PoeOAuthUtils.token,
            name,
            false,
            PoeOAuthUtils.userName
          );
        });
      });
    },

    async setStrictness(level, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const levels = f.fileSelectionHandler.getCurrentFilterObject().filterBranch.strictnessLevels;
        const target = levels.find((candidate) => candidate.name === level);
        if (!target) return {error: {code: "STRICTNESS_NOT_FOUND", details: {level, levels: levels.map((candidate) => candidate.name)}}};
        await f.fileSelectionHandler.selectFilter("strictness", target);
        return {
          ok: true,
          strictness: level,
          levels: levels.map((candidate) => candidate.name),
          revision: await sha256(canonicalJson(f.changeStorage.getAutoSave()))
        };
      });
    },

    selfCheck() {
      const missing = [];
      const f = app();
      if (!f) missing.push("gFilterBlade");
      if (!f || !f.isLoaded) missing.push("gFilterBlade.isLoaded");
      if (!f || !f.fileSelectionHandler) missing.push("gFilterBlade.fileSelectionHandler");
      if (f && f.fileSelectionHandler && typeof f.fileSelectionHandler.handleCustomFile !== "function") {
        missing.push("gFilterBlade.fileSelectionHandler.handleCustomFile");
      }
      if (f && f.fileSelectionHandler && typeof f.fileSelectionHandler.selectFilter !== "function") {
        missing.push("gFilterBlade.fileSelectionHandler.selectFilter");
      }
      if (!f || !f.changeStorage) missing.push("gFilterBlade.changeStorage");
      if (f && f.changeStorage && typeof f.changeStorage.getAutoSave !== "function") {
        missing.push("gFilterBlade.changeStorage.getAutoSave");
      }
      if (!f || !f.filterData) missing.push("gFilterBlade.filterData");
      if (!f || !f.downloadScreen) missing.push("gFilterBlade.downloadScreen");
      if (typeof FilterSearch === "undefined") missing.push("FilterSearch");
      if (typeof FilterSearch !== "undefined" && typeof FilterSearch.getEntryByItem_Default !== "function") {
        missing.push("FilterSearch.getEntryByItem_Default");
      }
      if (typeof FilterSearch !== "undefined" && typeof FilterSearch.getEntryByTagId !== "function") {
        missing.push("FilterSearch.getEntryByTagId");
      }
      if (typeof VisualEditor === "undefined") missing.push("VisualEditor");
      if (typeof VisualEditor !== "undefined") {
        if (!Array.isArray(VisualEditor.indexToFilterIdentifier) ||
            VisualEditor.indexToFilterIdentifier.length !== expectedIdents.length ||
            expectedIdents.some((ident, index) => VisualEditor.indexToFilterIdentifier[index] !== ident)) {
          missing.push("VisualEditor.indexToFilterIdentifier");
        }
        if (!VisualEditor.prototype || typeof VisualEditor.prototype.set_Value !== "function") {
          missing.push("VisualEditor.prototype.set_Value");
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

  window.__fbBridge_v17 = bridge;
})();
`;
