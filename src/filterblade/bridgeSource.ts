// Bump both values for every bridge-source change; a live tab keeps the old
// bridge until the version check fails and reinstalls it.
export const BRIDGE_VERSION = 108;
export const BRIDGE_GLOBAL = "__fbBridge_v58";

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

  function parseRgbColor(value) {
    if (typeof value !== "string") return null;
    const match = value.match(/rgba?\(([^)]+)\)/i);
    if (!match) return null;
    const parts = match[1].split(",").map((part) => Number(part.trim()));
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return {r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1};
  }

  function relativeLuminance(c) {
    const channel = (value) => {
      const normalized = Math.max(0, Math.min(255, value)) / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  }

  function contrastRatio(a, b) {
    const first = relativeLuminance(a);
    const second = relativeLuminance(b);
    const lighter = Math.max(first, second);
    const darker = Math.min(first, second);
    return (lighter + 0.05) / (darker + 0.05);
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

  function rawDisplayNameOf(entry) {
    if (!entry) return "";
    try {
      if (typeof entry.getMeta === "function") {
        const meta = entry.getMeta("CustomUserEntryDisplayName");
        if (meta != null && String(meta) !== "") return String(meta);
      }
    } catch (error) {
      // Fall back to the entry metadata and display name.
    }
    const metadata = entry.metaData && entry.metaData.CustomUserEntryDisplayName;
    return metadata != null && String(metadata) !== "" ? String(metadata) : displayNameOf(entry);
  }

  function isFrozen(entry) {
    if (!entry) return false;
    try {
      if (typeof entry.getFrozen === "function") return entry.getFrozen() === true;
    } catch (error) {
      // Fall back to the property below.
    }
    return entry.frozen === true;
  }

  function sectionTagsOf(entry) {
    try {
      const tags = entry && typeof entry.isSectionEntry === "function" ? entry.isSectionEntry() : null;
      return Array.isArray(tags) ? tags.map(String) : null;
    } catch (error) {
      return null;
    }
  }

  function waypointEntry(waypoint) {
    const entry = waypoint && waypoint.entry;
    if (entry == null) return null;
    if (typeof entry === "object") return entry;
    const entryId = String(entry);
    return {entryId};
  }

  function waypointEntryId(waypoint) {
    const entry = waypointEntry(waypoint);
    return entry && entry.entryId != null ? String(entry.entryId) : null;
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

  function loadedState(f) {
    const save = f && f.changeStorage && typeof f.changeStorage.getCurrentlyLoadedSaveState === "function"
      ? f.changeStorage.getCurrentlyLoadedSaveState()
      : null;
    return {
      saveLoaded: !!save,
      customizerLoaded: !!(f && f.customizeTree && f.customizeTree.isLoaded)
    };
  }

  function requireLoaded(f) {
    const state = loadedState(f);
    if (state.saveLoaded) return null;
    return {error: {code: "CUSTOMIZER_NOT_LOADED", details: state}};
  }

  function isCustomRule(entry) {
    return !!entry && entryKind(entry) === "custom" && !isFrozen(entry);
  }

  function selectionOf(f) {
    const current = f.fileSelectionHandler.getCurrentFilterObject();
    return {
      baseFilter: String(f.fileSelectionHandler.currentFilter || ""),
      baseFilterDisplayName: String((current && current.filterBranch && current.filterBranch.displayName) || ""),
      strictness: String((current && current.strictness && current.strictness.name) || ""),
      theme: String(f.fileSelectionHandler.currentStyle || ""),
      fullName: String((current && current.fullName) || "")
    };
  }

  function themeEditChanges(f) {
    const out = [];
    if (!f || !f.changeStorage || typeof f.changeStorage.forEachChangeDo !== "function") return out;
    f.changeStorage.forEachChangeDo((change) => {
      if (!change) return;
      const ctor = change.constructor && change.constructor.name ? String(change.constructor.name) : "";
      if (ctor === "StyleChange") {
        out.push(change);
        return;
      }
      if (ctor === "DynamicChange" && change.changeValue && change.changeValue.logicName === "editStyleCombi") {
        out.push(change);
        return;
      }
      if (typeof change.getIdentifier === "function" && change.getIdentifier() === "UsedEntryStyleCombi" &&
          change.changeValue && change.changeValue.newValue != null) {
        out.push(change);
      }
    });
    return out;
  }

  async function waitForFilterLoad(f, timeoutMs = 120000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        if (f.isLoaded && f.changeStorage && !f.changeStorage.isCurrentlyLoadingSaveState) {
          const save = f.changeStorage.getAutoSave();
          if (save && typeof save.saveStateContent === "string") return true;
        }
      } catch (error) {
        // keep waiting
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  async function ensureCustomizeTree(f, timeoutMs = 30000) {
    if (f && f.customizeTree && f.customizeTree.isLoaded) return true;
    try {
      if (f.screenSelector && typeof f.screenSelector.selectDiv === "function") {
        f.screenSelector.selectDiv("customize");
      } else {
        const start = document.getElementById("startBigBtn_Customizer");
        const nav = document.getElementById("navBarBtncustomize");
        if (start && start.offsetParent !== null) start.click();
        else if (nav) nav.click();
        else return false;
      }
    } catch (error) {
      return false;
    }
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (f.customizeTree && f.customizeTree.isLoaded) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  }

  async function restoreThemeAndState(f, previousTheme, before) {
    try {
      if (previousTheme && f.fileSelectionHandler.currentStyle !== previousTheme) {
        await f.fileSelectionHandler.selectFilter("style", previousTheme);
      }
      const restored = await restoreState(before);
      return restored;
    } catch (error) {
      return {ok: false, message: String(error && error.message ? error.message : error)};
    }
  }

  async function restoreSelectionAndState(f, previous, before) {
    try {
      if (f.fileSelectionHandler.currentFilter !== previous.baseFilter) {
        await f.fileSelectionHandler.selectFilter("filter", previous.baseFilter);
      }
      if (selectionOf(f).strictness !== previous.strictness) {
        await f.fileSelectionHandler.selectFilter("strictness", previous.strictness);
      }
      if (f.fileSelectionHandler.currentStyle !== previous.theme) {
        await f.fileSelectionHandler.selectFilter("style", previous.theme);
      }
      return await restoreState(before);
    } catch (error) {
      return {ok: false, message: String(error && error.message ? error.message : error)};
    }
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

  function themeCollection(f) {
    return f && f.filterData && f.filterData.filterEntryStyles
      ? f.filterData.filterEntryStyles
      : null;
  }

  function resolveTheme(f, styleId) {
    const collection = themeCollection(f);
    if (!collection) return null;
    const raw = String(styleId == null ? "" : styleId).trim().toLowerCase();
    if (raw.length === 0) return null;
    if (collection.styleToDetails[raw]) return collection.styleToDetails[raw];
    const prefixed = raw.startsWith(".custom_") ? raw : ".custom_" + raw;
    return collection.styleToDetails[prefixed] || null;
  }

  function themeSummary(style) {
    if (!style) return null;
    const entry = style.styleContentFilterEntry;
    return {
      styleId: String(style.id),
      name: String(style.entryName || style.id),
      category: String(style.entryCategory || ""),
      description: style.styleDescription ? String(style.styleDescription) : "",
      initiallyCreated: !!style.initiallyCreated,
      entryCount: Array.isArray(style.filterEntries) ? style.filterEntries.length : 0,
      entries: (Array.isArray(style.filterEntries) ? style.filterEntries : []).map((filterEntry) => ({
        entryId: String(filterEntry.entryId),
        name: displayNameOf(filterEntry),
        kind: entryKind(filterEntry)
      })),
      style: styleOf(entry),
      sound: soundOf(entry),
      effect: normalizeEffect(safeDynamic(entry, "PlayEffect")),
      minimap: normalizeMinimap(safeDynamic(entry, "MinimapIcon")),
      disableDropSound: safeDynamic(entry, "DisableDropSound") === true
    };
  }

  async function applyThemeStyle(style, styleInput) {
    if (!style || !style.styleContentFilterEntry) throw new Error("theme style entry unavailable");
    if (styleInput == null) return;
    const item = Item.createEmptyUtilityHelperItem();
    item.addUtilStat("source", "StyleCombiEditor");
    const ve = new VisualEditor(style.styleContentFilterEntry, [item], "");
    ve.getValuesFromFilterEntry();
    // The style content entry has no DOM element; skip the editor UI refresh.
    ve.updateUI = () => {};
    ve.updateSpecialEnvironment = async () => {};
    const value = ve.value;
    const apply = async (index, next) => {
      value.putValue(index, next);
      await value.applyToEntry(index);
    };
    if (own(styleInput, "textColor")) {
      await apply(0, styleInput.textColor == null ? null : normalizeColor(styleInput.textColor));
    }
    if (own(styleInput, "borderColor")) {
      await apply(1, styleInput.borderColor == null ? null : normalizeColor(styleInput.borderColor));
    }
    if (own(styleInput, "backgroundColor")) {
      await apply(2, styleInput.backgroundColor == null ? null : normalizeColor(styleInput.backgroundColor));
    }
    if (own(styleInput, "fontSize")) {
      await apply(3, styleInput.fontSize == null ? null : Number(styleInput.fontSize));
    }
    if (own(styleInput, "sound")) {
      await apply(4, normalizeSoundInput(styleInput.sound));
    }
    if (own(styleInput, "effect")) {
      await apply(7, normalizeEffectInput(styleInput.effect));
    }
    if (own(styleInput, "minimap")) {
      await apply(6, normalizeMinimapInput(styleInput.minimap));
    }
    if (own(styleInput, "disableDropSound")) {
      await apply(8, styleInput.disableDropSound == null ? null : styleInput.disableDropSound === true);
    }
  }

  function capabilitiesOf(kind) {
    if (kind === "catalog") {
      return [
        "style.textColor", "style.borderColor", "style.backgroundColor", "style.fontSize",
        "visibility", "sound", "effect", "minimap", "disableDropSound", "styleCombo"
      ];
    }
    return ["read"];
  }

  const SOUND_IDENTS = [
    "PlayAlertSound",
    "PlayAlertSoundPositional",
    "CustomAlertSound",
    "CommunitySound"
  ];
  const APPEARANCE_PROPERTIES = [
    "textColor", "borderColor", "backgroundColor", "fontSize",
    "sound", "effect", "minimap", "disableDropSound", "styleCombo"
  ];
  const INDIVIDUAL_APPEARANCE = APPEARANCE_PROPERTIES.filter((property) => property !== "styleCombo");

  function own(object, key) {
    return object != null && Object.prototype.hasOwnProperty.call(object, key);
  }

  function styleComboExists(id) {
    const styles = app() && app().filterData ? app().filterData.filterEntryStyles : null;
    if (!styles || !styles.styleToDetails || !own(styles.styleToDetails, String(id))) return false;
    const detail = styles.styleToDetails[String(id)];
    return detail == null || detail.isValid !== false;
  }

  function soundOf(entry) {
    for (const ident of SOUND_IDENTS) {
      const sound = normalizeSound(safeDynamic(entry, ident));
      if (sound) return sound;
    }
    return null;
  }

  function appearanceList(name) {
    if (typeof VisualEditor === "undefined" || !Array.isArray(VisualEditor[name])) return null;
    return VisualEditor[name];
  }

  function appearanceStringSet(name) {
    const list = appearanceList(name);
    if (!list) return null;
    return new Set(list.map((entry) => String(entry)));
  }

  function hasControlCharacters(value) {
    return /[\u0000-\u001f\u007f]/.test(String(value));
  }

  function appearanceValueError(field, value) {
    return {code: "APPEARANCE_VALUE_INVALID", details: {field, value: String(value)}};
  }

  function validateAppearanceStyle(style) {
    if (!style) return null;
    if (own(style, "sound") && style.sound != null) {
      const sound = style.sound;
      if (!SOUND_IDENTS.includes(sound.ident)) return appearanceValueError("sound.ident", sound.ident);
      const id = String(sound.id);
      if (id === "" || hasControlCharacters(id)) return appearanceValueError("sound.id", id);
      const volume = Number(sound.volume);
      if (!Number.isFinite(volume) || volume < 0 || volume > 300) {
        return appearanceValueError("sound.volume", volume);
      }
      if (sound.ident === "PlayAlertSound" || sound.ident === "PlayAlertSoundPositional") {
        const ids = appearanceStringSet("soundID");
        if (!ids) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "soundID"}};
        if (!ids.has(id)) return appearanceValueError("sound.id", id);
      } else if (sound.ident === "CommunitySound") {
        const names = appearanceStringSet("communitySounds");
        if (!names) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "communitySounds"}};
        if (!names.has(id)) return appearanceValueError("sound.id", id);
      }
    }
    if (own(style, "effect") && style.effect != null) {
      const color = String(style.effect.color);
      if (color === "" || hasControlCharacters(color)) return appearanceValueError("effect.color", color);
      const colors = appearanceStringSet("beamColors");
      if (!colors) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "beamColors"}};
      if (!colors.has(color)) return appearanceValueError("effect.color", color);
    }
    if (own(style, "minimap") && style.minimap != null) {
      const size = String(style.minimap.size);
      const color = String(style.minimap.color);
      const shape = String(style.minimap.shape);
      const sizes = appearanceList("mapIconSizes");
      if (!sizes) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "mapIconSizes"}};
      if (!sizes.some((entry) => String(entry[0]) === size)) return appearanceValueError("minimap.size", size);
      const colors = appearanceStringSet("mapIconColors");
      if (!colors) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "mapIconColors"}};
      if (!colors.has(color)) return appearanceValueError("minimap.color", color);
      const shapes = appearanceStringSet("mapIconShapes");
      if (!shapes) return {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {field: "mapIconShapes"}};
      if (!shapes.has(shape)) return appearanceValueError("minimap.shape", shape);
    }
    return null;
  }

  function normalizeSoundInput(sound) {
    if (sound == null) return null;
    return [String(sound.ident), [String(sound.id), Number(sound.volume)]];
  }

  function stringArray(value) {
    if (typeof value === "string") return value === "" ? [] : [value];
    if (!Array.isArray(value)) return [];
    return value.map((item) => String(item)).filter((item) => item !== "");
  }

  function uniqueStrings(values) {
    return [...new Set(values.map((value) => String(value == null ? "" : value)).filter((value) => value !== ""))];
  }

  function uniqueNumbers(values) {
    return [...new Set(values.filter((value) => Number.isFinite(value)))].sort((left, right) => left - right);
  }

  function lockedItemsOf(list) {
    try {
      if (list && typeof list.getLockedItems === "function") {
        return stringArray(list.getLockedItems()).sort();
      }
    } catch (error) {
      // fall through to lockData
    }
    const lockData = list && list.lockData ? list.lockData : {};
    return Object.keys(lockData).filter((key) => lockData[key] === true).sort();
  }

  function buildersByTierList() {
    const f = app();
    const builders = f && f.commandManager ? f.commandManager.entryBuilderDictionary : null;
    const map = new Map();
    for (const key of Object.keys(builders || {})) {
      const group = builders[key] && builders[key].tierListGroup;
      if (group == null) continue;
      const id = String(group);
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(String(key));
    }
    for (const list of map.values()) list.sort();
    return map;
  }

  function tierListInfo(list, id, builders) {
    const entries = list && Array.isArray(list.filterEntries) ? list.filterEntries : [];
    const tiers = uniqueStrings(entries.map((entry) => entry.tierTagTier)).sort();
    const groups = uniqueStrings(entries.map((entry) => entry.strictnessGroup)).sort();
    const types = uniqueStrings(entries.map((entry) => entry.tierTagType)).sort();
    const builderIds = builders.get(String(id)) || [];
    const locked = lockedItemsOf(list);
    return {
      tierListId: String(id),
      label: groups[0] || builderIds[0] || ("Tier list " + id),
      entryCount: entries.length,
      tierCount: tiers.length,
      tiers,
      groups,
      types,
      builders: builderIds,
      lockedCount: locked.length
    };
  }

  function isOptionComment(raw, index) {
    const lineStart = raw.lastIndexOf("\n", index) + 1;
    const prefix = raw.slice(lineStart, index);
    return prefix.includes("//");
  }

  function matchingParen(raw, open) {
    let depth = 0;
    let quote = null;
    let escaped = false;
    for (let index = open; index < raw.length; index++) {
      const char = raw[index];
      if (quote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "(") depth++;
      else if (char === ")") {
        depth--;
        if (depth === 0) return index;
      }
    }
    return -1;
  }

  function splitCallArguments(text) {
    const args = [];
    let start = 0;
    let depth = 0;
    let quote = null;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (quote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "[" || char === "{" || char === "(") depth++;
      else if (char === "]" || char === "}" || char === ")") depth--;
      else if (char === "," && depth === 0) {
        args.push(text.slice(start, index).trim());
        start = index + 1;
      }
    }
    args.push(text.slice(start).trim());
    return args;
  }

  function optionString(value) {
    const text = String(value == null ? "" : value).trim();
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
      try {
        return JSON.parse(text);
      } catch (error) {
        return text.slice(1, -1);
      }
    }
    return null;
  }

  function countTopLevelArrayItems(value) {
    const text = String(value == null ? "" : value).trim();
    if (!text.startsWith("[") || !text.endsWith("]")) return null;
    const inner = text.slice(1, -1);
    if (inner.trim() === "") return 0;
    let depth = 0;
    let count = 1;
    let quote = null;
    let escaped = false;
    for (let index = 0; index < inner.length; index++) {
      const char = inner[index];
      if (quote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "[") depth++;
      else if (char === "]") depth--;
      else if (char === "," && depth === 0) count++;
    }
    return count;
  }

  function splitTopLevel(value) {
    const text = String(value == null ? "" : value).trim();
    const parts = [];
    let start = 0;
    let depth = 0;
    let quote = null;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (quote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "[" || char === "{" || char === "(") depth++;
      else if (char === "]" || char === "}" || char === ")") depth--;
      else if (char === "," && depth === 0) {
        parts.push(text.slice(start, index).trim());
        start = index + 1;
      }
    }
    parts.push(text.slice(start).trim());
    return parts;
  }

  function optionName(value) {
    const text = String(value == null ? "" : value).trim();
    if (text === "") return null;
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
      try {
        return JSON.parse(text);
      } catch (error) {
        return text.slice(1, -1);
      }
    }
    return text;
  }

  function parseNestedStringArrays(value) {
    const text = String(value == null ? "" : value).trim();
    if (!text.startsWith("[") || !text.endsWith("]")) return null;
    const inner = text.slice(1, -1).trim();
    if (inner === "") return [];
    const rows = [];
    for (const rawRow of splitTopLevel(inner)) {
      const row = rawRow.trim();
      if (!row.startsWith("[") || !row.endsWith("]")) return null;
      const body = row.slice(1, -1).trim();
      if (body === "") {
        rows.push([]);
        continue;
      }
      const names = splitTopLevel(body).map(optionName);
      if (names.some((name) => name == null || name === "")) return null;
      rows.push(names);
    }
    return rows;
  }

  function btmDefinitions() {
    const f = app();
    const raw = f && f.optionData && f.optionData.inputFile ? f.optionData.inputFile.raw : null;
    if (typeof raw !== "string" || raw.trim() === "") {
      return {definitions: [], errors: ["option file raw is unavailable"]};
    }
    const definitions = new Map();
    const errors = [];
    const needle = "BaseTypeMatrix";
    let cursor = 0;
    while (true) {
      const index = raw.indexOf(needle, cursor);
      if (index < 0) break;
      cursor = index + needle.length;
      if (isOptionComment(raw, index)) continue;
      const open = raw.indexOf("(", cursor);
      if (open < 0) {
        errors.push("missing BaseTypeMatrix call parenthesis");
        break;
      }
      if (raw.slice(cursor, open).trim() !== "") continue;
      const close = matchingParen(raw, open);
      if (close < 0) {
        errors.push("unterminated BaseTypeMatrix call");
        break;
      }
      const args = splitCallArguments(raw.slice(open + 1, close));
      const name = optionString(args[0]);
      const version = optionString(args[1]);
      const ruleSetName = optionString(args[2]);
      const catchall = args[3] == null ? "" : args[3].trim();
      const tierArgument = args.length >= 6 ? args[5] : args[4];
      let tiers = parseNestedStringArrays(tierArgument);
      if (tiers == null && args.length === 6 && (args[5] == null || args[5].trim() === "")) {
        tiers = parseNestedStringArrays(args[4]);
      }
      if (!name || version == null || ruleSetName == null ||
          (catchall !== "true" && catchall !== "false") ||
          tiers == null || tiers.length === 0) {
        errors.push("invalid BaseTypeMatrix definition" + (name ? ": " + name : ""));
        cursor = close + 1;
        continue;
      }
      definitions.set(name, {
        btmName: name,
        version,
        ruleSetName,
        catchall: catchall === "true",
        tiers,
        tierCount: tiers.length
      });
      cursor = close + 1;
    }
    return {definitions: [...definitions.values()], errors};
  }

  function btmVersion(definition, layer) {
    if (definition && definition.version) return definition.version;
    if (layer && layer.version) return layer.version;
    return "";
  }

  function btmLayers(save) {
    const layers = new Map();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        if (!change || change.changeType !== "dynamic") continue;
        const value = change.changeValue || {};
        if (!value.btmName) continue;
        const logicName = value.logicName == null ? null : String(value.logicName);
        if (logicName != null && logicName !== "btmMergedChange2026Q1") continue;
        const layer = value.layer || {};
        const rawChanges = layer.changes || {};
        const changes = Object.keys(rawChanges).map((baseType) => {
          const entry = rawChanges[baseType] || {};
          const tierValue = entry.tier;
          const tier = tierValue == null || tierValue === "" ? -1 : Number(tierValue);
          const modeValue = entry.mode;
          const mode = modeValue == null || modeValue === "" ? 0 : Number(modeValue);
          return {
            baseType,
            tier: Number.isFinite(tier) ? tier : -1,
            mode: Number.isFinite(mode) ? mode : 0,
            locked: (Number.isFinite(mode) ? mode : 0) === 2
          };
        }).sort((left, right) => left.baseType.localeCompare(right.baseType));
        // The save carries one merged layer per BTM; a later duplicate wins deterministically.
        layers.set(String(value.btmName), {
          version: value.btmVersion == null ? "" : String(value.btmVersion),
          layerId: layer.id == null ? null : String(layer.id),
          layerVersion: layer.version == null || layer.version === "" || !Number.isFinite(Number(layer.version))
            ? null
            : Number(layer.version),
          changes
        });
      }
    }
    return layers;
  }

  function btmChange(baseType, tier, mode) {
    if (typeof BtmChange !== "undefined") return new BtmChange(baseType, tier, mode);
    return {
      baseType,
      tier,
      mode,
      equals(other) {
        return !!other && this.baseType === other.baseType && this.tier === other.tier && this.mode === other.mode;
      }
    };
  }

  function btmTierClusters(f, definition) {
    const wanted = new Set();
    for (const tier of definition.tiers) for (const name of tier) wanted.add(name);
    const found = new Map();
    const seen = new Set();
    const walk = (value, depth) => {
      if (!value || typeof value !== "object" || depth > 20 || seen.has(value)) return;
      seen.add(value);
      if (typeof value.name === "string" && wanted.has(value.name) && Array.isArray(value.entryList)) {
        const existing = found.get(value.name);
        if (!existing || (existing.entryList.length === 0 && value.entryList.length > 0)) {
          found.set(value.name, value);
        }
      }
      for (const key of Object.keys(value)) {
        let child = null;
        try {
          child = value[key];
        } catch (error) {
          continue;
        }
        if (child && typeof child === "object") walk(child, depth + 1);
      }
    };
    walk(f.filterData ? f.filterData.filterStructure : null, 0);
    if (f.customizeTree && f.customizeTree.root) walk(f.customizeTree.root, 0);
    const missing = [...wanted].filter((name) => {
      const cluster = found.get(name);
      return !cluster || !Array.isArray(cluster.entryList) || cluster.entryList.length === 0;
    });
    if (missing.length > 0) {
      return {error: {code: "BTM_TIER_ENTRY_MISSING", details: {missing: missing.slice(0, 20)}}};
    }
    return {clusters: found};
  }

  function buildBtmData(f, definition, save) {
    if (typeof BaseTypeMatrixData === "undefined" || typeof BaseTypeMatrixData.createParamObj !== "function") {
      return {error: {code: "BTM_DATA_UNAVAILABLE", details: {missing: ["BaseTypeMatrixData"]}}};
    }
    const resolved = btmTierClusters(f, definition);
    if (resolved.error) return resolved;
    const tierData = definition.tiers.map((names, tier) => ({
      tier,
      entries: names.map((name) => resolved.clusters.get(name)),
      items: []
    }));
    const params = BaseTypeMatrixData.createParamObj(
      tierData,
      definition.btmName,
      definition.version,
      definition.ruleSetName,
      []
    );
    const data = new BaseTypeMatrixData({id: "fb-bridge-btm"}, params, definition.catchall);
    data.init();
    const local = data.data && data.data.localLayer ? data.data.localLayer : null;
    if (!local) return {error: {code: "BTM_DATA_UNAVAILABLE", details: {missing: ["localLayer"]}}};
    const layer = btmLayers(save).get(definition.btmName) || null;
    local.id = layer && layer.layerId ? layer.layerId : "local";
    local.version = layer && layer.layerVersion != null ? layer.layerVersion : 1;
    local.changes = {};
    for (const change of layer ? layer.changes : []) {
      local.changes[change.baseType] = btmChange(change.baseType, change.tier, change.mode);
    }
    return {data, layer};
  }

  function liveBtmMatrix(btmName) {
    if (typeof BaseTypeMatrixUI === "undefined" || typeof BaseTypeMatrixUI.findByName !== "function") {
      return {error: {code: "BTM_UI_UNAVAILABLE", details: {missing: ["BaseTypeMatrixUI"]}}};
    }
    const ui = BaseTypeMatrixUI.findByName(String(btmName));
    const matrix = ui && ui.data ? ui.data : null;
    if (!matrix || !matrix.data || !matrix.initial_b2t) {
      return {error: {code: "BTM_UI_UNAVAILABLE", details: {btmName: String(btmName)}}};
    }
    return {matrix, btm: matrix.data, ui};
  }

  function simItemFields(item) {
    const stats = item && item.stats ? item.stats : {};
    const value = (key) => (stats[key] && stats[key].value !== undefined ? stats[key].value : null);
    return {
      class: value("Class"),
      baseType: value("BaseType"),
      rarity: value("Rarity"),
      stackSize: value("StackSize"),
      itemLevel: value("ItemLevel"),
      areaLevel: value("AreaLevel"),
      dropLevel: value("DropLevel"),
      quality: value("Quality"),
      corrupted: value("Corrupted"),
      identified: value("Identified"),
      sockets: value("Sockets"),
      hasExplicitMod: value("HasExplicitMod")
    };
  }

  function simDescribeEntry(entry, includeText) {
    if (!entry) return null;
    const typeTags = Array.isArray(entry.typeTags) ? entry.typeTags.map(String) : [];
    let displayName = "";
    try {
      displayName = typeof entry.getDisplayName === "function" ? String(entry.getDisplayName() || "") : "";
    } catch (error) {
      displayName = "";
    }
    const get = (ident) => {
      try {
        const value = entry.getDynamicValue(ident);
        return value === undefined ? null : value;
      } catch (error) {
        return null;
      }
    };
    let rawText;
    if (includeText) {
      try {
        rawText = typeof entry.getEntryText === "function" ? String(entry.getEntryText()) : null;
      } catch (error) {
        rawText = null;
      }
    }
    const showHide = get("ShowHide");
    const result = {
      entryId: String(entry.entryId),
      name: displayName || null,
      nameSource: displayName ? "displayName" : "typeTags",
      typeTags,
      tierType: entry.tierTagType == null ? null : String(entry.tierTagType),
      tier: entry.tierTagTier == null ? null : String(entry.tierTagTier),
      strictnessGroup: entry.strictnessGroup == null ? null : String(entry.strictnessGroup),
      priorityIndex: entry.priorityIndex == null ? null : Number(entry.priorityIndex),
      isHideLayer: typeTags.some((tag) => tag.indexOf("$type->hidelayer") >= 0),
      isCatchAll: typeTags.some((tag) => tag.indexOf("$tier->final") >= 0),
      style: {
        showHide,
        visible: showHide === "Show",
        fontSize: get("SetFontSize"),
        textColor: get("SetTextColor"),
        borderColor: get("SetBorderColor"),
        backgroundColor: get("SetBackgroundColor"),
        minimapIcon: get("MinimapIcon"),
        playEffect: get("PlayEffect"),
        playAlertSound: get("PlayAlertSound"),
        disableDropSound: get("DisableDropSound"),
        styleCombo: get("UsedEntryStyleCombi")
      }
    };
    if (includeText) result.rawText = rawText;
    return result;
  }

  function btmTierRepresents(data, tier, baseType) {
    if (!data || typeof data.isEntryRepresentingBaseType !== "function") return true;
    const overview = data.tierToEntryOverview ? data.tierToEntryOverview[tier] : null;
    if (!Array.isArray(overview)) return true;
    for (const cluster of overview) {
      for (const entry of Array.isArray(cluster && cluster.entryList) ? cluster.entryList : []) {
        try {
          if (data.isEntryRepresentingBaseType(baseType, entry)) return true;
        } catch (error) {
          continue;
        }
      }
    }
    return false;
  }

  function btmAssignments(data) {
    const map = new Map();
    const addEntry = (entry) => {
      if (!entry || typeof entry.getDynamicValue !== "function") return;
      const baseTypes = entry.getDynamicValue("BaseType");
      if (!Array.isArray(baseTypes)) return;
      const id = entry.entryId == null ? "" : String(entry.entryId);
      for (const baseType of baseTypes) {
        if (!map.has(baseType)) map.set(baseType, new Set());
        map.get(baseType).add(id);
      }
    };
    for (const tier of Object.keys(data.tierToEntryOverview || {})) {
      for (const entry of data.tierToEntryOverview[tier] || []) {
        if (entry && Array.isArray(entry.entryList)) {
          for (const child of entry.entryList) addEntry(child);
        } else {
          addEntry(entry);
        }
      }
    }
    return map;
  }

  function btmEntryTiers(data) {
    const map = new Map();
    for (const tier of Object.keys(data.tierToEntryOverview || {})) {
      for (const entry of data.tierToEntryOverview[tier] || []) {
        if (!entry) continue;
        if (Array.isArray(entry.entryList)) {
          for (const child of entry.entryList) map.set(String(child.entryId), Number(tier));
        } else {
          map.set(String(entry.entryId), Number(tier));
        }
      }
    }
    return map;
  }

  function btmLayerMap(layer) {
    const map = new Map();
    for (const change of layer ? layer.changes : []) {
      map.set(change.baseType, {tier: change.tier, mode: change.mode});
    }
    return map;
  }

  function btmLayerDiff(before, after) {
    const beforeMap = btmLayerMap(before);
    const afterMap = btmLayerMap(after);
    const changes = [];
    const names = new Set([...beforeMap.keys(), ...afterMap.keys()]);
    for (const baseType of names) {
      const from = beforeMap.get(baseType) || null;
      const to = afterMap.get(baseType) || null;
      if (!from && !to) continue;
      if (from && to && from.tier === to.tier && from.mode === to.mode) continue;
      changes.push({baseType, from, to});
    }
    return changes.sort((left, right) => left.baseType.localeCompare(right.baseType));
  }

  function saveChangeMap(save) {
    const map = new Map();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        const value = change.changeValue || {};
        let key = null;
        if (change.changeType === "dynamic") {
          key = "dynamic|" + String(value.btmName || "") + "|" + String(value.logicName || "");
        } else {
          const ident = value.identifier && value.identifier.identifier ? value.identifier.identifier : value.identifier;
          const item = value.items && value.items[0];
          const ruleId = item && item.utilStats
            ? (item.utilStats.cName || (item.utilStats.itemTag && item.utilStats.itemTag.value) || "unknown")
            : (value.entryId != null ? "entry:" + String(value.entryId) : "global");
          key = String(change.changeType) + "|" + String(ruleId) + "|" + String(ident);
        }
        map.set(key, canonicalJson(value));
      }
    }
    return map;
  }

  function changedSaveKeys(before, after) {
    const beforeMap = saveChangeMap(before);
    const afterMap = saveChangeMap(after);
    const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
    return [...keys].filter((key) => beforeMap.get(key) !== afterMap.get(key)).sort();
  }

  function tierPanelEntryId(panel) {
    return panel && panel.filterEntry && panel.filterEntry.entryId != null
      ? String(panel.filterEntry.entryId)
      : String(panel && panel.id != null ? panel.id : "");
  }

  function tierPanelTier(panel) {
    return panel && panel.filterEntry && panel.filterEntry.tierTagTier != null
      ? String(panel.filterEntry.tierTagTier)
      : "";
  }

  function tierPanelLocked(panel, baseType) {
    if (!panel || !panel.filterEntry || typeof panel.filterEntry.getTierList !== "function") {
      throw new Error("TIER_LIST_NOT_EDITABLE: lock state unavailable");
    }
    const list = panel.filterEntry.getTierList();
    if (!list || typeof list.isItemLocked !== "function") {
      throw new Error("TIER_LIST_NOT_EDITABLE: lock state unavailable");
    }
    return !!list.isItemLocked(baseType);
  }

  function tierPanelPlacements(group) {
    const map = new Map();
    for (const panel of Object.values(group.panels || {})) {
      const id = String(panel.id);
      for (const baseType of Array.isArray(panel.value) ? panel.value : []) {
        if (!map.has(baseType)) map.set(baseType, new Set());
        map.get(baseType).add(id);
      }
    }
    return map;
  }

  function tierPanelLocks(group) {
    const map = new Map();
    for (const panel of Object.values(group.panels || {})) {
      for (const baseType of Array.isArray(panel.value) ? panel.value : []) {
        if (!map.has(baseType)) map.set(baseType, false);
        if (tierPanelLocked(panel, baseType)) map.set(baseType, true);
      }
    }
    return map;
  }

  function tierPanelInfo(panel, locked) {
    return {
      entryId: tierPanelEntryId(panel),
      tier: tierPanelTier(panel),
      locked: !!locked
    };
  }

  function tierGuiOrder(save, builderName) {
    const content = parseContent(save);
    const meta = content && content.metaData ? content.metaData : null;
    const perBuilder = meta && meta.CustomRuleGuiOrders ? meta.CustomRuleGuiOrders[String(builderName)] : null;
    return perBuilder && Array.isArray(perBuilder.guiOrders)
      ? perBuilder.guiOrders.map((entry) => String(entry && entry.entryId))
      : [];
  }

  function tierChangesFor(save, entryId) {
    const wanted = String(entryId);
    const out = [];
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        if (change.changeType !== "tier" || !change.changeValue) continue;
        if (String(change.changeValue.entryId) === wanted) out.push(change.changeValue);
      }
    }
    return out;
  }

  function isTierBuilder(builder) {
    return !!builder && !!builder.elementAdder && builder.skipInitialEntry === true;
  }

  function isTierStructureEntry(entry) {
    if (!entry) return false;
    if (entry.tierTagType != null && String(entry.tierTagType) !== "") return true;
    if (entry.tierTagTier != null && String(entry.tierTagTier) !== "") return true;
    const builder = entry.parentEntryBuilder || entry.entryBuilder;
    return !!(builder && builder.skipInitialEntry === true);
  }

  function tierBuilderFor(f, tierListId, builderName) {
    const dictionary = f && f.commandManager ? f.commandManager.entryBuilderDictionary : null;
    if (!dictionary) return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "builder dictionary unavailable"}}};
    if (builderName != null) {
      const builder = dictionary[String(builderName)];
      if (!builder || !builder.elementAdder) {
        return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "tier builder not found", builderName: String(builderName)}}};
      }
      if (Number(builder.tierListGroup) !== Number(tierListId)) {
        return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "builder belongs to another tier list", builderName: String(builderName)}}};
      }
      if (builder.elementAdder.isHidden) {
        return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "hidden builder", builderName: String(builderName)}}};
      }
      if (!isTierBuilder(builder)) {
        return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "builder is not a tier builder", builderName: String(builderName)}}};
      }
      return {builder};
    }
    const candidates = Object.values(dictionary).filter((builder) =>
      isTierBuilder(builder) && Number(builder.tierListGroup) === Number(tierListId) && !builder.elementAdder.isHidden
    );
    if (candidates.length === 0) {
      return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "no non-hidden tier builder", tierListId: String(tierListId)}}};
    }
    if (candidates.length > 1) {
      return {
        error: {
          code: "TIER_TARGET_AMBIGUOUS",
          details: {reason: "multiple tier builders", tierListId: String(tierListId), builders: candidates.map((builder) => String(builder.name))}
        }
      };
    }
    return {builder: candidates[0]};
  }

  function tierGroupFor(f, tierListId) {
    if (typeof CustomSet === "undefined" || typeof CustomSet.getGlobalSetGroupManager !== "function") {
      return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "CustomSet unavailable"}}};
    }
    const manager = CustomSet.getGlobalSetGroupManager();
    const group = manager && manager.groups ? manager.groups[String(tierListId)] : null;
    if (!group || !group.panels) {
      return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {tierListId: String(tierListId)}}};
    }
    return {group, panels: Object.values(group.panels)};
  }

  function tierPanelForEntry(panels, entryId) {
    const wanted = String(entryId);
    const matches = panels.filter((panel) => tierPanelEntryId(panel) === wanted);
    if (matches.length === 0) return {error: {code: "TIER_TARGET_NOT_FOUND", details: {entryId: wanted}}};
    if (matches.length > 1) return {error: {code: "TIER_TARGET_AMBIGUOUS", details: {entryId: wanted, count: matches.length}}};
    return {panel: matches[0]};
  }

  function tierAllowedKeys(group) {
    const allowed = new Set();
    for (const panel of Object.values(group.panels || {})) {
      const entry = panel.filterEntry || {};
      const names = [
        typeof entry.getDisplayName === "function" ? entry.getDisplayName() : null,
        ...(Array.isArray(entry.linkedSearchNames) ? entry.linkedSearchNames : []),
        entry.tierTagType && entry.tierTagTier ? entry.tierTagType + ";" + entry.tierTagTier : null,
        entry.entryId != null ? "entry:" + String(entry.entryId) : null,
        entry.entryId != null ? String(entry.entryId) : null
      ].filter((name) => name != null && name !== "");
      for (const name of names) {
        for (const ident of ["BaseType", "BaseTypeLock"]) {
          allowed.add("normal|" + name + "|" + ident);
          allowed.add("conditional|" + name + "|" + ident);
        }
      }
    }
    return allowed;
  }

  function normalizeEffectInput(effect) {
    if (effect == null) return null;
    return effect.temp ? [String(effect.color), "Temp"] : [String(effect.color)];
  }

  function normalizeMinimapInput(minimap) {
    if (minimap == null) return null;
    return [String(minimap.size), String(minimap.color), String(minimap.shape)];
  }

  function resolveEditTarget(f, edit) {
    const optionsMap = f && f.loggedGlobals ? f.loggedGlobals.OptionBasedItems : null;
    if (edit == null || (edit.id == null && edit.entryId == null)) {
      return {error: {code: "EDIT_TARGET_REQUIRED"}};
    }
    const directId = edit.entryId != null ? String(edit.entryId) : null;
    if (directId != null && f && f.filterData && Array.isArray(f.filterData.filterEntries)) {
      const direct = f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === directId);
      if (direct) {
        if (edit.id != null && String(edit.id) !== directId) {
          return {error: {code: "RULE_MISMATCH", details: {id: edit.id, entryId: directId, actualEntryId: directId}}};
        }
        if (isCustomRule(direct)) {
          const names = [directId, displayNameOf(direct)].filter(Boolean);
          return {edit, key: directId, item: null, entry: direct, tag: "", names};
        }
        if (entryKind(direct) !== "catalog") {
          return {
            error: {
              code: "RULE_NOT_EDITABLE",
              details: {entryId: directId, kind: entryKind(direct), frozen: isFrozen(direct)}
            }
          };
        }
      }
    }
    if (!optionsMap || typeof FilterSearch === "undefined") {
      return {error: {code: "FILTERBLADE_NOT_LOADED"}};
    }
    let key = edit.id != null ? String(edit.id) : null;
    let item = key != null ? optionsMap[key] : null;
    let entry = item ? FilterSearch.getEntryByItem_Default(item) : null;
    if (key != null && (!item || !entry)) {
      return {error: {code: "RULE_NOT_FOUND", details: {id: key}}};
    }
    if (edit.entryId != null && entry == null) {
      const entryId = String(edit.entryId);
      for (const candidateKey of Object.keys(optionsMap)) {
        const candidateItem = optionsMap[candidateKey];
        const candidateEntry = FilterSearch.getEntryByItem_Default(candidateItem);
        if (candidateEntry && String(candidateEntry.entryId) === entryId) {
          key = candidateKey;
          item = candidateItem;
          entry = candidateEntry;
          break;
        }
      }
      if (!entry) {
        const all = f.filterData && Array.isArray(f.filterData.filterEntries)
          ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === entryId)
          : null;
        if (!all) return {error: {code: "ENTRY_NOT_FOUND", details: {entryId}}};
        return {error: {code: "RULE_NOT_EDITABLE", details: {entryId, kind: entryKind(all)}}};
      }
    }
    if (edit.entryId != null && String(entry.entryId) !== String(edit.entryId)) {
      return {
        error: {
          code: "RULE_MISMATCH",
          details: {id: key, entryId: edit.entryId, actualEntryId: String(entry.entryId)}
        }
      };
    }
    if (key == null) key = String(entry.entryId);
    const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
    const names = [key, tag, item.utilStats && item.utilStats.cName].filter(Boolean).map(String);
    return {edit, key, item, entry, tag, names};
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
      sound: soundOf(entry),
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

  function conditionKind(name) {
    if (name === "Target" || name === "CustomUserEntryDisplayName" || name === "ConditionalEntryPriorityIndex") {
      return "metadata";
    }
    if (name === "Continue") return "action";
    if (name === "ShowHide" || name === "MinimapIcon" || name === "DisableDropSound" ||
        name === "CustomAlertSound" || name === "CommunitySound" || name === "UsedEntryStyleCombi" ||
        name.startsWith("Set") || name.startsWith("Play")) {
      return "style";
    }
    return "condition";
  }

  function entryConditions(entry) {
    const appearances = new Set(typeof entry.getAppearanceIdents === "function" ? entry.getAppearanceIdents() : []);
    const idents = typeof entry.getIdentList === "function" ? entry.getIdentList() : [];
    const counts = new Map();
    const conditions = [];
    for (let lineIndex = 0; lineIndex < idents.length; lineIndex++) {
      const rawIdent = idents[lineIndex];
      const name = identName(rawIdent);
      if (!name || name === "Show" || name === "Hide" || name === "ShowHide" || appearances.has(name)) continue;
      const occurrence = (counts.get(name) || 0) + 1;
      counts.set(name, occurrence);
      conditions.push({
        ident: name,
        lineIndex,
        identIndex: occurrence,
        kind: conditionKind(name),
        operator: entry.get_Opera ? entry.get_Opera(name, false, occurrence) : "==",
        value: safeDynamic(entry, name, occurrence)
      });
    }
    return conditions;
  }

  function customRuleSummary(entry, order, deltas, sections, targets) {
    const summary = entrySummary(entry, order, deltas, sections);
    const builder = entry.parentEntryBuilder || entry.entryBuilder || null;
    let targetWaypoint = null;
    if (builder && typeof builder.getCurrentWaypointIDforCustomRule === "function") {
      try {
        targetWaypoint = builder.getCurrentWaypointIDforCustomRule(entry.entryId);
      } catch (error) {
        targetWaypoint = null;
      }
    }
    if (targetWaypoint == null) targetWaypoint = targets.get(String(entry.entryId)) ?? null;
    const f = app();
    const waypoint = targetWaypoint && f && f.filterData && f.filterData.waypoints &&
      typeof f.filterData.waypoints.getByID === "function"
      ? f.filterData.waypoints.getByID(targetWaypoint)
      : null;
    const conditions = entryConditions(entry);
    return {
      ...summary,
      frozen: isFrozen(entry),
      builderName: builder && builder.name ? String(builder.name) : null,
      tierListGroup: builder && builder.tierListGroup != null ? builder.tierListGroup : null,
      targetWaypoint: targetWaypoint == null ? null : String(targetWaypoint),
      targetSection: waypoint && waypoint.name != null ? String(waypoint.name) : null,
      conditionCount: conditions.filter((condition) => condition.kind === "condition").length
    };
  }

  function customRuleNewId(requestHash, builderName) {
    const text = String(requestHash || "");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    // FilterBlade resolves a custom rule's GUI dropdown by checking that the
    // entry id contains the builder name (VisualEntryDropDownSelector.setEntry).
    return String(builderName) + "D" + (hash >>> 0).toString(36);
  }

  function resolveTemplateBuilder(f, op) {
    if (op.templateBuilderName != null) {
      const dictionary = f && f.commandManager ? f.commandManager.entryBuilderDictionary : null;
      const builder = dictionary ? dictionary[String(op.templateBuilderName)] : null;
      if (!builder || typeof builder.addAdditionalEntry !== "function") {
        return {error: {code: "TEMPLATE_NOT_FOUND", details: {templateBuilderName: op.templateBuilderName}}};
      }
      return {builder};
    }
    if (op.templateEntryId != null) {
      const entryId = String(op.templateEntryId);
      const entry = f && f.filterData && Array.isArray(f.filterData.filterEntries)
        ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === entryId)
        : null;
      const builder = entry ? (entry.parentEntryBuilder || entry.entryBuilder) : null;
      if (!entry || !isFrozen(entry) || !builder || typeof builder.addAdditionalEntry !== "function") {
        return {error: {code: "TEMPLATE_NOT_FOUND", details: {templateEntryId: entryId}}};
      }
      return {builder};
    }
    return {error: {code: "TEMPLATE_REQUIRED"}};
  }

  function customRuleFor(f, entryId) {
    if (!f || !f.filterData || !Array.isArray(f.filterData.filterEntries)) {
      return {error: {code: "CUSTOMIZER_NOT_LOADED", details: loadedState(f)}};
    }
    const wanted = String(entryId);
    const entry = f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === wanted);
    if (!entry) return {error: {code: "CUSTOM_RULE_NOT_FOUND", details: {entryId: wanted}}};
    if (!isCustomRule(entry)) {
      return {
        error: {
          code: "CUSTOM_RULE_NOT_EDITABLE",
          details: {entryId: wanted, kind: entryKind(entry), frozen: isFrozen(entry)}
        }
      };
    }
    return {entry};
  }

  function customRuleEditState(entry, order, deltas, sections, targets) {
    const summary = customRuleSummary(entry, order, deltas, sections, targets);
    return {
      entryId: String(entry.entryId),
      name: summary.name,
      targetWaypoint: summary.targetWaypoint,
      priority: summary.priority,
      conditions: entryConditions(entry),
      style: summary.style,
      showHide: summary.showHide,
      styleCombo: summary.styleCombo,
      tierListGroup: summary.tierListGroup,
      frozen: summary.frozen,
      active: summary.active
    };
  }

  function customRuleEditStates(f, deltas, sections, targets) {
    const states = new Map();
    const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
    entries.forEach((entry, order) => {
      if (!isCustomRule(entry)) return;
      const state = customRuleEditState(entry, order, deltas, sections, targets);
      states.set(state.entryId, state);
    });
    return states;
  }

  function sameJson(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  function changedConditionalEntries(before, after) {
    const beforeMap = conditionalChangeMap(before);
    const afterMap = conditionalChangeMap(after);
    const changed = new Set();
    const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
    for (const key of keys) {
      if (sameJson(beforeMap.get(key), afterMap.get(key))) continue;
      const entryId = key.slice(0, key.indexOf("|"));
      if (entryId) changed.add(entryId);
    }
    return changed;
  }

  function conditionalChangeMap(save) {
    const map = new Map();
    const content = parseContent(save);
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        if (change.changeType !== "conditional") continue;
        const value = change.changeValue;
        if (!value || value.entryId == null) continue;
        const identifier = value.identifier || {};
        const ident = identifier.identifier != null ? String(identifier.identifier) : "unknown";
        const index = identifier.index == null ? 0 : Number(identifier.index);
        map.set(String(value.entryId) + "|" + ident + "|" + index, value.newValue);
      }
    }
    return map;
  }

  function nonConditionalChangeList(save) {
    const content = parseContent(save);
    const changes = [];
    for (const group of content && content.changeGroups ? content.changeGroups : []) {
      for (const change of group.groupChanges ? group.groupChanges : []) {
        if (change.changeType !== "conditional") changes.push(change);
      }
    }
    return changes;
  }

  function nonConditionalChangeSignature(save) {
    return JSON.stringify(nonConditionalChangeList(save));
  }

  function changedConditionalKeys(before, after) {
    const beforeMap = conditionalChangeMap(before);
    const afterMap = conditionalChangeMap(after);
    const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
    return [...keys].filter((key) => !sameJson(beforeMap.get(key), afterMap.get(key)));
  }

  function validRuleName(value) {
    const name = typeof value === "string" ? value.trim() : "";
    if (name.length === 0 || name.length > 200) return null;
    if (/[\u0000-\u001f\u007f]/.test(name)) return null;
    return name;
  }

  function validPriority(value) {
    return Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : null;
  }

  function metadataChangeValue(op) {
    if (op.op === "rename") {
      const name = validRuleName(op.name);
      if (name == null) return {error: {code: "NAME_INVALID", details: {name: op.name}}};
      return {ident: "CustomUserEntryDisplayName", newValue: {newName: name}, value: name};
    }
    if (op.op === "setTarget") {
      if (typeof op.waypointId !== "string" || op.waypointId.length === 0) {
        return {error: {code: "WAYPOINT_NOT_FOUND", details: {waypointId: op.waypointId}}};
      }
      return {ident: "Target", newValue: {waypointId: op.waypointId}, value: op.waypointId};
    }
    if (op.op === "setPriority") {
      const priority = validPriority(op.priority);
      if (priority == null) return {error: {code: "PRIORITY_INVALID", details: {priority: op.priority}}};
      return {ident: "ConditionalEntryPriorityIndex", newValue: {newPrioIndex: priority}, value: priority};
    }
    return null;
  }

  function conditionStrategy(ident) {
    try {
      return {ok: true, strategy: getFilterIdentStrategy(ident)};
    } catch (error) {
      return {ok: false, error: {code: "CONDITION_IDENT_UNKNOWN", details: {ident}}};
    }
  }

  function conditionOccurrences(entry, ident) {
    return entryConditions(entry).filter((condition) => condition.ident === ident);
  }

  function conditionSemantic(condition) {
    return {
      ident: condition.ident,
      kind: condition.kind,
      operator: condition.operator,
      value: condition.value
    };
  }

  function normalizeConditionList(conditions) {
    const counts = new Map();
    return conditions.map((condition) => {
      const occurrence = (counts.get(condition.ident) || 0) + 1;
      counts.set(condition.ident, occurrence);
      const semantic = conditionSemantic(condition);
      return {
        ident: semantic.ident,
        identIndex: occurrence,
        kind: semantic.kind,
        operator: semantic.operator,
        value: semantic.value
      };
    });
  }

  function conditionTarget(entry, op) {
    if (typeof op.ident !== "string" || op.ident.length === 0) {
      return {error: {code: "CONDITION_IDENT_UNKNOWN", details: {ident: op.ident}}};
    }
    if (op.ident === "Show" || op.ident === "Hide" || conditionKind(op.ident) !== "condition") {
      return {error: {code: "CONDITION_NOT_EDITABLE", details: {ident: op.ident, kind: conditionKind(op.ident)}}};
    }
    const strategy = conditionStrategy(op.ident);
    if (!strategy.ok) return {error: strategy.error};
    if (strategy.strategy !== "set" && strategy.strategy !== "numeric" && strategy.strategy !== "bool" && strategy.strategy !== "direct") {
      return {error: {code: "CONDITION_NOT_EDITABLE", details: {ident: op.ident, strategy: strategy.strategy}}};
    }
    const occurrences = conditionOccurrences(entry, op.ident);
    let identIndex = op.identIndex == null ? null : Number(op.identIndex);
    if (identIndex != null && (!Number.isInteger(identIndex) || identIndex < 1)) {
      return {error: {code: "CONDITION_INDEX_INVALID", details: {ident: op.ident, identIndex: op.identIndex}}};
    }
    if (op.op === "removeCondition") {
      if (occurrences.length === 0) return {error: {code: "CONDITION_NOT_FOUND", details: {ident: op.ident}}};
      if (identIndex == null) identIndex = occurrences.length === 1 ? 1 : null;
      if (identIndex == null) return {error: {code: "CONDITION_INDEX_REQUIRED", details: {ident: op.ident}}};
      if (identIndex > occurrences.length) {
        return {error: {code: "CONDITION_NOT_FOUND", details: {ident: op.ident, identIndex}}};
      }
    } else {
      if (identIndex == null) {
        if (occurrences.length === 0) identIndex = 1;
        else if (occurrences.length === 1) identIndex = 1;
        else return {error: {code: "CONDITION_INDEX_REQUIRED", details: {ident: op.ident}}};
      }
      if (identIndex > occurrences.length + 1) {
        return {error: {code: "CONDITION_INDEX_INVALID", details: {ident: op.ident, identIndex, count: occurrences.length}}};
      }
    }
    const occurrence = identIndex <= occurrences.length ? occurrences[identIndex - 1] : null;
    if (op.lineIndex != null && (!occurrence || occurrence.lineIndex !== Number(op.lineIndex))) {
      return {
        error: {
          code: "CONDITION_INDEX_INVALID",
          details: {ident: op.ident, identIndex, lineIndex: op.lineIndex, actualLineIndex: occurrence ? occurrence.lineIndex : null}
        }
      };
    }
    return {
      ok: true,
      strategy: strategy.strategy,
      identIndex,
      occurrence,
      isNew: occurrence == null,
      count: occurrences.length
    };
  }

  function validConditionOperator(value) {
    return typeof value === "string" && ["==", "!=", ">", ">=", "<", "<=", "any"].includes(value);
  }

  function conditionChangeValue(entry, op, target) {
    if (op.op === "removeCondition") {
      if (target.strategy === "set") {
        return {identifier: {identifier: op.ident, mode: "change", index: target.identIndex, version: 3, isReal: true}, newValue: {isWildcard: true, version: 2}};
      }
      if (target.strategy === "numeric") {
        return {identifier: {identifier: op.ident, mode: "normal", index: target.identIndex, version: 3, isReal: true}, newValue: {isWildcard: true, numericValue: null, operator: null, version: 2}};
      }
      return {identifier: {identifier: op.ident, mode: "normal", index: target.identIndex, version: 3, isReal: true}, newValue: false};
    }
    if (target.strategy === "set") {
      if (!Array.isArray(op.value) || op.value.length === 0) {
        return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
      }
      const desired = [];
      for (const item of op.value) {
        if (typeof item !== "string") return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
        const text = item.trim();
        if (text.length === 0 || /[\u0000-\u001f\u007f]/.test(text)) {
          return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: item}}};
        }
        desired.push(text);
      }
      if (new Set(desired).size !== desired.length) {
        return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value, reason: "duplicate values"}}};
      }
      const operator = op.operator == null
        ? (target.occurrence && target.occurrence.operator != null ? target.occurrence.operator : "==")
        : op.operator;
      const operatorOk = typeof operator === "string"
        ? ["", "==", "!=", ">", ">=", "<", "<="].includes(operator)
        : (Array.isArray(operator) && operator.length === 2 && validConditionOperator(operator[0]) &&
           Number.isInteger(operator[1]) && operator[1] >= 0);
      if (!operatorOk) {
        return {error: {code: "CONDITION_OPERATOR_INVALID", details: {ident: op.ident, operator}}};
      }
      const current = entry.getDynamicValue(op.ident, false, target.identIndex);
      const currentList = Array.isArray(current) ? current.map(String) : [];
      const added = desired.filter((value) => !currentList.includes(value));
      const removed = currentList.filter((value) => !desired.includes(value));
      if (added.length === 0 && removed.length === 0 && sameJson(operator, target.occurrence ? target.occurrence.operator : "==")) {
        return {error: {code: "NO_CHANGES", details: {ident: op.ident, identIndex: target.identIndex}}};
      }
      return {
        identifier: {identifier: op.ident, mode: "change", index: target.identIndex, version: 3, isReal: true},
        newValue: {version: 2, logic: "change", isWildcard: false, added, removed, operator},
        expected: {operator, value: desired}
      };
    }
    if (target.strategy === "numeric") {
      const value = op.value;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
      }
      const operator = op.operator == null
        ? (target.occurrence && target.occurrence.operator ? target.occurrence.operator : ">=")
        : op.operator;
      if (!validConditionOperator(operator)) {
        return {error: {code: "CONDITION_OPERATOR_INVALID", details: {ident: op.ident, operator}}};
      }
      return {
        identifier: {identifier: op.ident, mode: "normal", index: target.identIndex, version: 3, isReal: true},
        newValue: {isWildcard: false, numericValue: value, operator, version: 2},
        expected: {operator, value}
      };
    }
    if (target.strategy === "bool") {
      if (typeof op.value !== "boolean") return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
      return {
        identifier: {identifier: op.ident, mode: "normal", index: target.identIndex, version: 3, isReal: true},
        newValue: op.value ? "True" : "False",
        expected: {operator: target.occurrence ? target.occurrence.operator : "==", value: op.value ? "True" : "False"}
      };
    }
    if (typeof op.value !== "string" && typeof op.value !== "number" && typeof op.value !== "boolean") {
      return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
    }
    if (typeof op.value === "string" && (op.value.length > 500 || /[\u0000-\u001f\u007f]/.test(op.value))) {
      return {error: {code: "CONDITION_VALUE_INVALID", details: {ident: op.ident, value: op.value}}};
    }
    return {
      identifier: {identifier: op.ident, mode: "normal", index: target.identIndex, version: 3, isReal: true},
      newValue: String(op.value),
      expected: {operator: target.occurrence ? target.occurrence.operator : "==", value: String(op.value)}
    };
  }

  function applyExpectedCondition(conditions, op, target) {
    const positions = [];
    for (let i = 0; i < conditions.length; i++) if (conditions[i].ident === op.ident) positions.push(i);
    const position = target.identIndex <= positions.length ? positions[target.identIndex - 1] : null;
    if (op.op === "removeCondition") {
      if (position != null) conditions.splice(position, 1);
      return conditions;
    }
    const afterCondition = entryConditionsSnapshotValue(op, target);
    if (target.isNew || position == null) conditions.push(afterCondition);
    else conditions[position] = afterCondition;
    return conditions;
  }

  function expectedConditions(beforeConditions, op, target) {
    return normalizeConditionList(applyExpectedCondition(beforeConditions.map(conditionSemantic), op, target));
  }
  function entryConditionsSnapshotValue(op, target) {
    if (target.expected) {
      return {
        ident: op.ident,
        identIndex: target.identIndex,
        kind: "condition",
        operator: target.expected.operator,
        value: target.expected.value
      };
    }
    if (target.strategy === "numeric") {
      return {
        ident: op.ident,
        identIndex: target.identIndex,
        kind: "condition",
        operator: op.operator == null && target.occurrence ? target.occurrence.operator : op.operator,
        value: Number(op.value)
      };
    }
    if (target.strategy === "bool") {
      return {
        ident: op.ident,
        identIndex: target.identIndex,
        kind: "condition",
        operator: target.occurrence ? target.occurrence.operator : "==",
        value: op.value ? "True" : "False"
      };
    }
    return {
      ident: op.ident,
      identIndex: target.identIndex,
      kind: "condition",
      operator: target.occurrence ? target.occurrence.operator : "==",
      value: String(op.value)
    };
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

  function contentFingerprint(save) {
    try {
      const content = parseContent(save);
      return content == null ? null : canonicalJson(content);
    } catch {
      return null;
    }
  }

  function normalizedBtmContent(save, name, redundantBases) {
    try {
      const content = parseContent(save);
      if (content == null || typeof content !== "object") return null;
      const copy = JSON.parse(JSON.stringify(content));
      if (!Array.isArray(copy.changeGroups)) return null;
      for (const group of copy.changeGroups) {
        if (!group || typeof group !== "object" || !Array.isArray(group.groupChanges)) continue;
        const remaining = [];
        for (const change of group.groupChanges) {
          if (!change || typeof change !== "object") {
            remaining.push(change);
            continue;
          }
          const value = change.changeValue && typeof change.changeValue === "object" ? change.changeValue : {};
          if (change.changeType !== "dynamic" || String(value.btmName == null ? "" : value.btmName) !== name) {
            remaining.push(change);
            continue;
          }
          const logicName = value.logicName == null ? null : String(value.logicName);
          if (logicName != null && logicName !== "btmMergedChange2026Q1") {
            remaining.push(change);
            continue;
          }
          const layer = value.layer && typeof value.layer === "object" ? value.layer : {};
          const changes = layer.changes && typeof layer.changes === "object" ? layer.changes : {};
          let removedRedundant = false;
          for (const baseType of redundantBases) {
            if (Object.prototype.hasOwnProperty.call(changes, baseType)) {
              delete changes[baseType];
              removedRedundant = true;
            }
          }
          if (removedRedundant && Object.keys(changes).length === 0) continue;
          remaining.push(change);
        }
        group.groupChanges = remaining;
      }
      return canonicalJson(copy);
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
        const ruleId = value.entryId != null
          ? String(value.entryId)
          : (item && item.utilStats
              ? (item.utilStats.cName || (item.utilStats.itemTag && item.utilStats.itemTag.value) || "unknown")
              : "global");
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
    if (ident === "PlayAlertSound" || ident === "PlayAlertSoundPositional" ||
        ident === "CustomAlertSound" || ident === "CommunitySound") {
      return "sound";
    }
    return {
      SetTextColor: "textColor",
      SetBorderColor: "borderColor",
      SetBackgroundColor: "backgroundColor",
      SetFontSize: "fontSize",
      ShowHide: "visibility",
      MinimapIcon: "minimap",
      PlayEffect: "effect",
      DisableDropSound: "disableDropSound",
      UsedEntryStyleCombi: "styleCombo"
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

  function prepareImportFilterText(text) {
    let source = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (source.length > 0 && source[source.length - 1] !== "\n") source += "\n";
    const versionMatch = source.match(/^#\s*VERSION:\s*(.+)$/m);
    const version = versionMatch && versionMatch[1].trim() ? versionMatch[1].trim() : "0.0.0";
    // FilterBlade requires a strictness header in the first entries so it can
    // rewrite "# TYPE: 0-SOFT" to the selected strictness. Always prepend a
    // canonical pair; a duplicate header from the source is harmless.
    return "# VERSION: " + version + "\n# TYPE:     0-SOFT\n" + source;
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

  async function addCustomRule(f, before, beforeRevision, op, options) {
    const template = resolveTemplateBuilder(f, op);
    if (template.error) return template;
    const builder = template.builder;
    const id = op.newEntryId != null ? String(op.newEntryId) : customRuleNewId(options.idHash || options.requestHash, builder.name);
    if (id.length === 0) return {error: {code: "NAME_INVALID", details: {entryId: id}}};
    if (String(builder.name) !== "" && id.indexOf(String(builder.name)) < 0) {
      return {error: {code: "CUSTOM_RULE_ID_INVALID", details: {entryId: id, builderName: String(builder.name)}}};
    }
    if (builder.entryCollection && builder.entryCollection[id] != null) {
      return {error: {code: "CUSTOM_RULE_EXISTS", details: {entryId: id}}};
    }
    if (f.filterData && Array.isArray(f.filterData.filterEntries) &&
        f.filterData.filterEntries.some((entry) => String(entry.entryId) === id)) {
      return {error: {code: "CUSTOM_RULE_EXISTS", details: {entryId: id}}};
    }
    const name = op.name == null ? null : validRuleName(op.name);
    if (op.name != null && name == null) return {error: {code: "NAME_INVALID", details: {name: op.name}}};
    if (op.priority != null && validPriority(op.priority) == null) {
      return {error: {code: "PRIORITY_INVALID", details: {priority: op.priority}}};
    }
    if (op.targetWaypoint != null) {
      const waypoints = f.filterData && f.filterData.waypoints;
      const waypoint = waypoints && typeof waypoints.getByID === "function" ? waypoints.getByID(op.targetWaypoint) : null;
      if (!waypoint) return {error: {code: "WAYPOINT_NOT_FOUND", details: {waypointId: op.targetWaypoint}}};
    }
    const defaultTarget = op.targetWaypoint != null
      ? String(op.targetWaypoint)
      : (builder.defaultTarget == null ? null : String(builder.defaultTarget));
    if (options.dryRun) {
      const priority = op.priority != null ? op.priority : (Number.isFinite(builder.priorityIndex) ? builder.priorityIndex : null);
      return {
        data: {
          beforeRevision,
          revision: beforeRevision,
          changes: [{entryId: id, property: "add", from: null, to: {name, targetWaypoint: defaultTarget, priority}}],
          createdEntryId: id,
          dryRun: true,
          saveState: before
        }
      };
    }

    let entry;
    try {
      builder.addAdditionalEntry(null, id);
      entry = builder.getEntry
        ? builder.getEntry(id)
        : (builder.entryCollection ? builder.entryCollection[id] : null);
      if (!entry) throw new Error("created entry missing from builder");
      if (typeof entry.disableEntry === "function") entry.disableEntry();
      if (typeof builder.integrate === "function") builder.integrate(id);
      if (typeof TierChange !== "undefined" && f.changeStorage && typeof f.changeStorage.addChange === "function") {
        f.changeStorage.addChange("tier", TierChange.createChangeValue(builder.name, "add", id));
      }
      const applyMeta = async (ident, newValue) => {
        const identifier = {identifier: ident, mode: "normal", index: 1, version: 3, isReal: false};
        const changeValue = ConditionalChange.createChangeValue(id, identifier, newValue);
        await f.changeStorage.addAndApplyChange("conditional", changeValue, entry);
      };
      if (name != null) await applyMeta("CustomUserEntryDisplayName", {newName: name});
      if (defaultTarget != null) await applyMeta("Target", {waypointId: defaultTarget});
      if (op.priority != null) await applyMeta("ConditionalEntryPriorityIndex", {newPrioIndex: op.priority});
      if (typeof entry.enableEntry === "function") entry.enableEntry();
      const adder = builder.elementAdder;
      if (adder && typeof adder.checkForNewTiers === "function") await adder.checkForNewTiers();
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
    const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
    const order = entries.findIndex((candidate) => String(candidate.entryId) === id);
    const created = order >= 0 ? entries[order] : null;
    const targets = targetMap(after);
    const sections = sectionMap(entries, targets);
    const summary = created ? customRuleSummary(created, order, deltaKeys(after), sections, targets) : null;
    const adder = builder.elementAdder;
    const adderIndex = adder && typeof adder.getIndexOfEntry === "function" && created ? adder.getIndexOfEntry(created) : null;
    const adderChild = adder && Array.isArray(adder.childElements) && adderIndex != null && adderIndex >= 0
      ? (adder.childElements[adderIndex] ?? null)
      : null;
    const adderOk = !adder || (adderIndex != null && adderIndex >= 0 && adderChild != null);
    const ok = !!created && isCustomRule(created) &&
      adderOk &&
      (name == null || summary.name === name) &&
      (op.targetWaypoint == null || summary.targetWaypoint === op.targetWaypoint) &&
      (op.priority == null || summary.priority === op.priority);
    if (!ok) {
      const restored = await restoreState(before);
      return {
        error: {
          code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
          details: {
            entryId: id,
            expected: {name, targetWaypoint: op.targetWaypoint ?? null, priority: op.priority ?? null, elementAdder: true},
            actual: {summary, elementAdder: {index: adderIndex, child: adderChild != null}},
            rolledBack: restored.ok,
            restoreError: restored.message
          }
        }
      };
    }
    const changes = [{
      entryId: id,
      property: "add",
      from: null,
      to: {name: summary.name, targetWaypoint: summary.targetWaypoint, priority: summary.priority}
    }];
    return {data: {beforeRevision, revision: afterRevision, changes, createdEntryId: id, dryRun: false, saveState: after}};
  }

  async function cloneCustomRule(f, before, beforeRevision, op, options) {
    const resolved = customRuleFor(f, op.entryId);
    if (resolved.error) return resolved;
    const source = resolved.entry;
    const initialBuilder = source.parentEntryBuilder || source.entryBuilder;
    const dictionary = f && f.commandManager ? f.commandManager.entryBuilderDictionary : null;
    const builder = initialBuilder && dictionary && initialBuilder.name && dictionary[initialBuilder.name]
      ? dictionary[initialBuilder.name]
      : initialBuilder;
    if (!builder || typeof source.clone !== "function") {
      return {error: {code: "CUSTOM_RULE_NOT_EDITABLE", details: {entryId: String(source.entryId), reason: "builder or clone unavailable"}}};
    }
    if (op.name == null || String(op.name).trim().length === 0) return {error: {code: "NAME_REQUIRED"}};
    const name = validRuleName(op.name);
    if (name == null) return {error: {code: "NAME_INVALID", details: {name: op.name}}};
    const id = op.newEntryId != null ? String(op.newEntryId) : customRuleNewId(options.idHash || options.requestHash, builder.name);
    if (String(builder.name) !== "" && id.indexOf(String(builder.name)) < 0) {
      return {error: {code: "CUSTOM_RULE_ID_INVALID", details: {entryId: id, builderName: String(builder.name)}}};
    }
    if (builder.entryCollection && builder.entryCollection[id] != null) {
      return {error: {code: "CUSTOM_RULE_EXISTS", details: {entryId: id}}};
    }
    if (f.filterData && Array.isArray(f.filterData.filterEntries) &&
        f.filterData.filterEntries.some((entry) => String(entry.entryId) === id)) {
      return {error: {code: "CUSTOM_RULE_EXISTS", details: {entryId: id}}};
    }

    const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
    const sourceOrder = entries.findIndex((candidate) => String(candidate.entryId) === String(source.entryId));
    const targets = targetMap(before);
    const sections = sectionMap(entries, targets);
    const sourceSummary = customRuleSummary(source, sourceOrder, deltaKeys(before), sections, targets);
    const targetWaypoint = op.targetWaypoint == null ? sourceSummary.targetWaypoint : String(op.targetWaypoint);
    if (op.targetWaypoint != null) {
      const waypoints = f.filterData && f.filterData.waypoints;
      const waypoint = waypoints && typeof waypoints.getByID === "function" ? waypoints.getByID(op.targetWaypoint) : null;
      if (!waypoint) return {error: {code: "WAYPOINT_NOT_FOUND", details: {waypointId: op.targetWaypoint}}};
    }
    const priority = op.priority == null ? sourceSummary.priority : op.priority;
    if (priority != null && validPriority(priority) == null) {
      return {error: {code: "PRIORITY_INVALID", details: {priority}}};
    }
    if (options.dryRun) {
      return {
        data: {
          beforeRevision,
          revision: beforeRevision,
          changes: [{entryId: id, property: "clone", from: String(source.entryId), to: id}],
          createdEntryId: id,
          dryRun: true,
          saveState: before
        }
      };
    }

    try {
      const clone = source.clone();
      if (!clone) throw new Error("clone unavailable");
      clone.entryId = id;
      clone.frozen = false;
      clone.active = true;
      clone.parentEntryBuilder = builder;
      if (builder.entryCollection) builder.entryCollection[id] = clone;
      if (typeof builder.addDefaultIntegrationData === "function") builder.addDefaultIntegrationData(id);
      if (targetWaypoint != null && typeof builder.updateCustomRuleTarget === "function") {
        if (!builder.updateCustomRuleTarget(id, targetWaypoint)) throw new Error("target update failed");
      }
      if (builder.accessCluster && builder.accessCluster.default && typeof builder.accessCluster.default.addEntry === "function") {
        builder.accessCluster.default.addEntry(clone);
      }
      if (typeof builder.integrate === "function") builder.integrate(id);
      if (typeof TierChange !== "undefined" && f.changeStorage && typeof f.changeStorage.addChange === "function") {
        f.changeStorage.addChange("tier", TierChange.createChangeValue(builder.name, "add", id));
      }
      const applyMeta = async (ident, newValue) => {
        const identifier = {identifier: ident, mode: "normal", index: 1, version: 3, isReal: false};
        const changeValue = ConditionalChange.createChangeValue(id, identifier, newValue);
        await f.changeStorage.addAndApplyChange("conditional", changeValue, clone);
      };
      await applyMeta("CustomUserEntryDisplayName", {newName: name});
      if (targetWaypoint != null) await applyMeta("Target", {waypointId: targetWaypoint});
      if (priority != null) await applyMeta("ConditionalEntryPriorityIndex", {newPrioIndex: priority});
      if (typeof clone.enableEntry === "function") clone.enableEntry();
      const adder = builder.elementAdder;
      if (adder && typeof adder.checkForNewTiers === "function") await adder.checkForNewTiers();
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
    const afterEntries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
    const cloneOrder = afterEntries.findIndex((candidate) => String(candidate.entryId) === id);
    const created = cloneOrder >= 0 ? afterEntries[cloneOrder] : null;
    const afterTargets = targetMap(after);
    const afterSections = sectionMap(afterEntries, afterTargets);
    const cloneSummary = created ? customRuleSummary(created, cloneOrder, deltaKeys(after), afterSections, afterTargets) : null;
    const adder = builder.elementAdder;
    const adderIndex = adder && typeof adder.getIndexOfEntry === "function" && created ? adder.getIndexOfEntry(created) : null;
    const adderChild = adder && Array.isArray(adder.childElements) && adderIndex != null && adderIndex >= 0
      ? (adder.childElements[adderIndex] ?? null)
      : null;
    const adderOk = !adder || (adderIndex != null && adderIndex >= 0 && adderChild != null);
    const semantic = (conditions) => normalizeConditionList(conditions || []);
    const ok = !!created && isCustomRule(created) &&
      adderOk &&
      cloneSummary.name === name &&
      sameJson(cloneSummary.style, sourceSummary.style) &&
      (targetWaypoint == null || cloneSummary.targetWaypoint === targetWaypoint) &&
      (priority == null || cloneSummary.priority === priority) &&
      sameJson(semantic(cloneSummary.conditions), semantic(sourceSummary.conditions));
    if (!ok) {
      const restored = await restoreState(before);
      return {
        error: {
          code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
          details: {
            entryId: id,
            sourceEntryId: String(source.entryId),
            expected: {name, targetWaypoint, priority, conditions: semantic(sourceSummary.conditions), style: sourceSummary.style, elementAdder: true},
            actual: {summary: cloneSummary, elementAdder: {index: adderIndex, child: adderChild != null}},
            rolledBack: restored.ok,
            restoreError: restored.message
          }
        }
      };
    }
    const changes = [{
      entryId: id,
      property: "clone",
      from: String(source.entryId),
      to: id
    }];
    return {data: {beforeRevision, revision: afterRevision, changes, createdEntryId: id, dryRun: false, saveState: after}};
  }

  async function removeCustomRule(f, before, beforeRevision, op, options) {
    const resolved = customRuleFor(f, op.entryId);
    if (resolved.error) return resolved;
    const entry = resolved.entry;
    const builder = entry.parentEntryBuilder || entry.entryBuilder;
    const adder = builder ? builder.elementAdder : null;
    if (!builder || !adder || typeof adder.getIndexOfEntry !== "function" || typeof adder.removeTier !== "function") {
      return {error: {code: "CUSTOM_RULE_NOT_EDITABLE", details: {entryId: String(entry.entryId), reason: "element adder unavailable"}}};
    }
    const index = adder.getIndexOfEntry(entry);
    if (index == null || index < 0) {
      return {error: {code: "CUSTOM_RULE_NOT_EDITABLE", details: {entryId: String(entry.entryId), reason: "entry not in element adder"}}};
    }
    const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
    const order = entries.findIndex((candidate) => String(candidate.entryId) === String(entry.entryId));
    const targets = targetMap(before);
    const sections = sectionMap(entries, targets);
    const summary = customRuleSummary(entry, order, deltaKeys(before), sections, targets);
    if (options.dryRun) {
      if (!Array.isArray(adder.childElements) || adder.childElements[index] == null) {
        return {error: {code: "CUSTOM_RULE_NOT_EDITABLE", details: {entryId: String(entry.entryId), reason: "entry element missing"}}};
      }
      return {
        data: {
          beforeRevision,
          revision: beforeRevision,
          changes: [{entryId: String(entry.entryId), property: "remove", from: summary, to: null}],
          dryRun: true,
          saveState: before
        }
      };
    }
    try {
      await adder.removeTier(index);
      if (typeof TierChange !== "undefined" && typeof TierChange.removeConditionalChangesByEntryID === "function") {
        TierChange.removeConditionalChangesByEntryID(
          TierChange.createChangeValue(builder.name, "remove", String(entry.entryId)),
        );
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
    const remaining = f.filterData && Array.isArray(f.filterData.filterEntries)
      ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === String(entry.entryId))
      : null;
    const residual = Array.from(conditionalChangeMap(after).keys()).filter((key) => key.startsWith(String(entry.entryId) + "|"));
    const removedFromAdder = adder.getIndexOfEntry(entry) < 0;
    const clearedChild = !Array.isArray(adder.childElements) || adder.childElements[index] == null;
    const ok = !remaining && residual.length === 0 && removedFromAdder && clearedChild;
    if (!ok) {
      const restored = await restoreState(before);
      return {
        error: {
          code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
          details: {
            entryId: String(entry.entryId),
            remaining: !!remaining,
            residualConditionalChanges: residual,
            elementAdder: {removed: removedFromAdder, childCleared: clearedChild},
            rolledBack: restored.ok,
            restoreError: restored.message
          }
        }
      };
    }
    const changes = [{entryId: String(entry.entryId), property: "remove", from: summary, to: null}];
    return {data: {beforeRevision, revision: afterRevision, changes, dryRun: false, saveState: after}};
  }

  const bridge = {
    version: ${BRIDGE_VERSION},

    getState() {
      return app().changeStorage.getAutoSave();
    },

    async navigate(screen) {
      const f = app();
      if (!f || !f.screenSelector) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const allowed = ["start", "overview", "customize", "simulate", "saveLoad", "style", "advanced", "download"];
      const target = String(screen == null ? "" : screen);
      if (allowed.indexOf(target) < 0) {
        return {error: {code: "SCREEN_NOT_FOUND", details: {screen: target, allowed}}};
      }
      if (target === "saveLoad" && (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn())) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      if (f.screenSelector.isBlockingScreenSwapping) {
        return {error: {code: "SCREEN_BLOCKED", details: {screen: target}}};
      }
      const previous = String(f.screenSelector.currentDivNumber || "");
      if (previous === target) return {screen: target, previousScreen: previous};
      try {
        f.screenSelector.selectDiv(target);
      } catch (error) {
        return {error: {code: "SCREEN_CHANGE_FAILED", message: String(error && error.message ? error.message : error)}};
      }
      const started = Date.now();
      while (Date.now() - started < 30000) {
        if (String(f.screenSelector.currentDivNumber || "") === target) {
          return {screen: target, previousScreen: previous};
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return {error: {code: "SCREEN_CHANGE_TIMEOUT", details: {screen: target, current: String(f.screenSelector.currentDivNumber || "")}}};
    },

    async explainItem(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      if (typeof FilterSearch === "undefined") {
        return {error: {code: "SIMULATOR_UNAVAILABLE", details: {missing: ["FilterSearch"]}}};
      }
      if (typeof ItemReCreator === "undefined" || typeof ItemReCreator.parseItemString !== "function") {
        return {error: {code: "ITEM_PARSER_UNAVAILABLE"}};
      }
      const text = input && input.itemText != null ? String(input.itemText) : "";
      if (text.trim().length === 0) return {error: {code: "ITEM_TEXT_REQUIRED"}};
      const areaLevel = Math.max(1, Math.min(Number(input && input.areaLevel) || 80, 99));
      let item;
      try {
        item = await ItemReCreator.parseItemString(text.replaceAll("\\n", "\n"), areaLevel);
      } catch (error) {
        return {
          error: {
            code: "ITEM_PARSE_FAILED",
            message: String(error && error.message ? error.message : error)
          }
        };
      }
      if (!item) return {error: {code: "ITEM_PARSE_FAILED", message: "parser returned no item"}};
      const search = new FilterSearch(f.filterData, "normal", false);
      search.initSearchByItem(item);
      const matched = simDescribeEntry(search.result[0] || null, true);
      const continueMatches = (search.continueResults || []).map((entry) => simDescribeEntry(entry, true));
      return {
        data: {
          revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
          areaLevel,
          item: simItemFields(item),
          matched,
          continueMatches
        }
      };
    },

    async simulate(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      if (typeof FilterSearch === "undefined") {
        return {error: {code: "SIMULATOR_UNAVAILABLE", details: {missing: ["FilterSearch"]}}};
      }
      const ls = f.lootSimulator;
      if (!ls || typeof f.initWeigtingData !== "function") {
        return {error: {code: "SIMULATOR_UNAVAILABLE"}};
      }
      const count = Math.max(1, Math.min(Number(input && input.count) || 20, 2000));
      const areaLevel = Math.max(1, Math.min(Number(input && input.areaLevel) || 80, 99));
      const mode = input && input.expensiveMode ? 1 : 0;
      const seed = input && input.seed != null ? Number(input.seed) >>> 0 : null;
      const beforeRevision = await sha256(canonicalJson(f.changeStorage.getAutoSave()));
      if (input && input.expectedRevision && input.expectedRevision !== beforeRevision) {
        return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
      }
      const g = f.loggedGlobals;
      const saved = {
        area: g.LootSimulator_AreaLevel,
        section: g.LootSimulator_Section,
        chances: g.LootSimulator_Chances,
        mode: g.LootsimulatorMode,
        random: Math.random,
        weighting: f.weightingData,
        depth: window.Option ? window.Option.optionDepthArray : undefined
      };
      let rng = seed;
      const seeded = () => {
        rng = (rng + 0x6D2B79F5) >>> 0;
        let value = rng;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
      };
      const warnings = [];
      try {
        if (seed != null) Math.random = seeded;
        g.LootSimulator_Section = {};
        g.LootSimulator_Chances = {};
        g.LootSimulator_AreaLevel = areaLevel;
        await f.initWeigtingData();
        const root = f.weightingData && f.weightingData.entries && f.weightingData.entries[0];
        if (!root) return {error: {code: "SIM_NO_WEIGHTING_DATA"}};
        const wanted = Array.isArray(input && input.sections) ? input.sections.map(String) : null;
        if (wanted) {
          const lower = new Set(wanted.map((section) => section.toLowerCase()));
          for (const key of Object.keys(g.LootSimulator_Section)) {
            const enabled = lower.has(key.toLowerCase());
            g.LootSimulator_Section[key] = enabled;
            if (enabled) lower.delete(key.toLowerCase());
          }
          if (lower.size > 0) warnings.push("unknown sections: " + [...lower].join(", "));
          if (!Object.keys(g.LootSimulator_Section).some((key) => g.LootSimulator_Section[key])) {
            return {error: {code: "NO_SECTIONS_SELECTED"}};
          }
        }
        g.LootsimulatorMode = mode;
        const bonusNames = Array.isArray(input && input.bonusModifiers)
          ? input.bonusModifiers.map(String)
          : [];
        const includeText = !!(input && input.includeText);
        const includeContinue = input == null || input.includeContinueMatches !== false;
        const items = [];
        const counts = {rolls: 0, nullRolls: 0, visible: 0, hidden: 0, hideLayer: 0, catchAll: 0};
        for (let index = 0; index < count; index++) {
          let item;
          try {
            item = root.roll(mode);
          } catch (error) {
            return {error: {code: "SIM_ITEM_FAILED", details: {index, message: String(error && error.message ? error.message : error)}}};
          }
          counts.rolls++;
          if (!item) {
            counts.nullRolls++;
            continue;
          }
          item.addUtilStat("source", "LootSimItem");
          if (typeof ls.applyBonusModifiers === "function") {
            await ls.applyBonusModifiers(item, bonusNames);
          }
          const search = new FilterSearch(f.filterData, "normal", false);
          search.initSearchByItem(item);
          const matched = simDescribeEntry(search.result[0] || null, includeText);
          if (matched && matched.isHideLayer) counts.hideLayer++;
          if (matched && matched.isCatchAll) counts.catchAll++;
          if (matched && matched.style && matched.style.visible) counts.visible++;
          else counts.hidden++;
          items.push({
            ...simItemFields(item),
            matched,
            continueMatches: includeContinue
              ? (search.continueResults || []).map((entry) => simDescribeEntry(entry, false))
              : []
          });
        }
        const afterRevision = await sha256(canonicalJson(f.changeStorage.getAutoSave()));
        if (afterRevision !== beforeRevision) {
          return {error: {code: "SIMULATION_MUTATED_STATE", details: {beforeRevision, afterRevision}}};
        }
        return {
          data: {
            revision: afterRevision,
            seed,
            areaLevel,
            expensiveMode: mode === 1,
            sections: Object.keys(g.LootSimulator_Section).filter((key) => g.LootSimulator_Section[key]),
            bonusModifiers: bonusNames,
            counts,
            warnings,
            total: items.length,
            items
          }
        };
      } finally {
        Math.random = saved.random;
        g.LootSimulator_AreaLevel = saved.area;
        g.LootSimulator_Section = saved.section;
        g.LootSimulator_Chances = saved.chances;
        if (saved.mode !== undefined) g.LootsimulatorMode = saved.mode;
        else delete g.LootsimulatorMode;
        f.weightingData = saved.weighting;
        if (window.Option && saved.depth !== undefined) window.Option.optionDepthArray = saved.depth;
      }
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

    listCustomSounds() {
      if (typeof CustomSoundFileSetup === "undefined") {
        return {error: {code: "SOUND_UI_UNAVAILABLE"}};
      }
      const sounds = CustomSoundFileSetup.getSoundList(false, true)
        .map((sound) => ({
          name: String(sound.name || ""),
          hasData: !!sound.data,
          dataType: sound.data ? typeof sound.data : null
        }))
        .filter((sound) => sound.name.length > 0);
      return {sounds};
    },

    uploadCustomSound(name, base64, mime) {
      if (typeof CustomSoundFileSetup === "undefined") {
        return {error: {code: "SOUND_UI_UNAVAILABLE"}};
      }
      const fileName = String(name == null ? "" : name).trim();
      if (fileName.length === 0 || fileName.indexOf(".") < 0) {
        return {error: {code: "SOUND_NAME_INVALID", details: {name: fileName}}};
      }
      if (typeof base64 !== "string" || base64.length === 0) {
        return {error: {code: "SOUND_DATA_REQUIRED"}};
      }
      if (base64.length > 12_000_000) {
        return {error: {code: "SOUND_TOO_LARGE", details: {base64Length: base64.length}}};
      }
      let binary;
      try {
        binary = atob(base64);
      } catch (error) {
        return {error: {code: "SOUND_DATA_INVALID", message: String(error && error.message ? error.message : error)}};
      }
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      const blob = new Blob([bytes], {type: mime || "audio/mpeg"});
      const url = URL.createObjectURL(blob);
      const existing = CustomSoundFileSetup.getIndexOfName(fileName);
      if (existing >= 0) {
        CustomSoundFileSetup.customSoundList[existing] = {name: fileName, data: url};
      } else {
        CustomSoundFileSetup.customSoundList.push({name: fileName, data: url});
      }
      CustomSoundFileSetup.prototype.saveToStorage.call(CustomSoundFileSetup);
      try {
        if (typeof SoundInputUI !== "undefined" && typeof SoundInputUI.updateAllSoundUI === "function") {
          SoundInputUI.updateAllSoundUI();
        }
      } catch (error) {
        // The dropdown may not be loaded; the list is still updated.
      }
      return {
        name: fileName,
        bytes: bytes.length,
        sounds: CustomSoundFileSetup.getSoundList(false, true)
          .map((sound) => ({name: String(sound.name || ""), hasData: !!sound.data}))
          .filter((sound) => sound.name.length > 0)
      };
    },

    removeCustomSound(name) {
      if (typeof CustomSoundFileSetup === "undefined") {
        return {error: {code: "SOUND_UI_UNAVAILABLE"}};
      }
      const fileName = String(name == null ? "" : name).trim();
      const before = CustomSoundFileSetup.getSoundList(false, true);
      if (before.some((sound) => sound.name !== fileName)) {
        CustomSoundFileSetup.customSoundList = CustomSoundFileSetup.customSoundList.filter((sound) =>
          sound == null || sound.name !== fileName
        );
      }
      const after = CustomSoundFileSetup.getSoundList(false, true).filter((sound) => sound.name !== fileName);
      CustomSoundFileSetup.customSoundList = after;
      CustomSoundFileSetup.prototype.saveToStorage.call(CustomSoundFileSetup);
      try {
        if (typeof SoundInputUI !== "undefined" && typeof SoundInputUI.updateAllSoundUI === "function") {
          SoundInputUI.updateAllSoundUI();
        }
      } catch (error) {
        // The dropdown may not be loaded; the list is still updated.
      }
      return {
        removed: before.length !== after.length,
        sounds: after.map((sound) => ({name: String(sound.name || ""), hasData: !!sound.data}))
      };
    },

    async exportCustomSounds() {
      if (typeof CustomSoundFileSetup === "undefined") {
        return {error: {code: "SOUND_UI_UNAVAILABLE"}};
      }
      const sounds = CustomSoundFileSetup.getSoundList(false, true).filter((sound) => sound.data);
      const files = [];
      for (const sound of sounds) {
        try {
          const response = await fetch(sound.data);
          const buffer = await response.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = "";
          const chunk = 0x8000;
          for (let index = 0; index < bytes.length; index += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
          }
          files.push({name: String(sound.name || "sound"), base64: btoa(binary), bytes: bytes.length});
        } catch (error) {
          files.push({name: String(sound.name || "sound"), error: String(error && error.message ? error.message : error)});
        }
      }
      return {files};
    },

    presetGet(name) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return Promise.resolve({error: {code: "NOT_LOGGED_IN"}});
      }
      return new Promise((resolve) => {
        BackendFacade.getManyProfileSaveStates(
          (states) => {
            const list = Array.isArray(states) ? states : (states && Array.isArray(states.value) ? states.value : []);
            const found = list.find((state) => state && state.save_state_name === name) || null;
            if (found) resolve({saveState: found});
            else resolve({error: {code: "PRESET_NOT_FOUND", details: {name}}});
          },
          (error, status) => resolve({error: {code: "PRESET_NOT_FOUND", details: {name, error: String(error), status}}}),
          [{save_state_name: name, iteration_count: -1}],
          true
        );
      });
    },

    async savePreset(input, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        if (input.confirm !== "SAVE") return {error: {code: "CONFIRM_REQUIRED", details: {expected: "SAVE"}}};
        const current = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        if (!current) return {error: {code: "STATE_INVALID", message: "no autosave"}};
        const beforeRevision = await sha256(canonicalJson(current));
        if (input.expectedRevision && input.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        const now = Date.now();
        const presetId = typeof randomString === "function" ? randomString(14, "aA#") : String(now);
        const target = Object.assign({}, current, {
          isNull: true,
          save_state_name: presetId,
          display_name: String(input.name),
          uuid: PoeOAuthUtils.uuid,
          user_name: PoeOAuthUtils.userName,
          tags: Array.isArray(input.tags) ? input.tags.map((tag) => Number(tag)).filter((tag) => Number.isInteger(tag) && tag >= 0) : [],
          is_preset: 1,
          is_public: 0,
          date_created: now,
          date_modified: now,
          iteration_count: 0,
          meta_json_string: Object.assign({}, current.meta_json_string, {
            saveStateDescription: input.description == null ? "" : String(input.description),
            changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0
          })
        });
        let uiError = null;
        try {
          await ProfileSaveStateEditingUI.updateSaveState(target, true, true);
        } catch (error) {
          uiError = String(error && error.message ? error.message : error);
        }
        let saved = null;
        for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
          const listed = await this.listPresets({scope: "my", query: String(input.name), limit: 100});
          if (!listed.error) {
            saved = listed.presets.find((preset) => preset.displayName === String(input.name)) || null;
          }
          if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!saved) {
          return {error: {code: "PRESET_SAVE_FAILED", message: uiError || "preset not visible", details: {presetId}}};
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            presetId: String(saved.saveStateName),
            displayName: String(saved.displayName),
            iterationCount: Number(saved.iterationCount) || 0
          }
        };
      });
    },

    async deletePreset(name, expectedIterationCount, confirm, opId) {
      return withOperation(opId, async () => {
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        if (confirm !== "DELETE") return {error: {code: "CONFIRM_REQUIRED", details: {expected: "DELETE"}}};
        const listed = await this.listPresets({scope: "my", limit: 100});
        if (listed.error) return listed;
        const existing = listed.presets.find((preset) => String(preset.saveStateName) === String(name)) || null;
        if (!existing) return {error: {code: "PRESET_NOT_FOUND", details: {name}}};
        if (expectedIterationCount != null && Number(existing.iterationCount) !== expectedIterationCount) {
          return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iterationCount}}};
        }
        const deleted = await new Promise((resolve) => {
          BackendFacade.deleteProfileSaveState(
            () => resolve({ok: true}),
            (error, status) => resolve({error: {code: "PRESET_DELETE_FAILED", details: {error: String(error), status}}}),
            PoeOAuthUtils.token,
            name,
            true,
            PoeOAuthUtils.userName
          );
        });
        if (deleted.error) return deleted;
        const verified = await this.listPresets({scope: "my", limit: 100});
        if (!verified.error && verified.presets.some((preset) => String(preset.saveStateName) === String(name))) {
          return {error: {code: "PRESET_DELETE_FAILED", details: {reason: "preset still visible", name}}};
        }
        return {data: {presetId: name, deleted: true}};
      });
    },

    async listCustomThemes() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const collection = themeCollection(f);
      if (!collection) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const themes = Object.keys(collection.styleToDetails)
        .map((key) => collection.styleToDetails[key])
        .filter((style) => style && !style.initiallyCreated)
        .map((style) => themeSummary(style))
        .sort((left, right) => left.styleId.localeCompare(right.styleId));
      return {
        revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
        themes
      };
    },

    async getTheme(styleId) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const style = resolveTheme(f, styleId);
      if (!style) return {error: {code: "THEME_NOT_FOUND", details: {styleId}}};
      return {
        revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
        theme: themeSummary(style)
      };
    },

    async createTheme(name, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const rawName = String(name == null ? "" : name).trim();
        if (rawName.length === 0 || rawName.length > 60 || rawName.indexOf("_") >= 0) {
          return {error: {code: "THEME_NAME_INVALID", details: {name: rawName}}};
        }
        const styleId = ".custom_" + rawName.toLowerCase();
        if (resolveTheme(f, styleId)) {
          return {error: {code: "THEME_EXISTS", details: {styleId}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        try {
          await f.changeStorage.addAndApplyChange(
            "dynamic",
            DynamicChange.createChangeValue("manageStyleCombi", {styleId, operation: "add"}),
            null,
            null
          );
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_CREATE_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const after = f.changeStorage.getAutoSave();
        const style = resolveTheme(f, styleId);
        const content = parseContent(after);
        const hasAdd = content && content.changeGroups
          ? content.changeGroups.some((group) => (group.groupChanges || []).some((change) =>
              change.changeType === "dynamic" &&
              change.changeValue &&
              change.changeValue.logicName === "manageStyleCombi" &&
              change.changeValue.styleId === styleId &&
              change.changeValue.operation === "add"
            ))
          : false;
        if (!style || !hasAdd) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_CREATE_FAILED" : "ROLLBACK_FAILED",
              details: {styleId, hasStyle: !!style, hasAdd, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            theme: themeSummary(style)
          }
        };
      });
    },

    async editTheme(styleId, styleInput, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const style = resolveTheme(f, styleId);
        if (!style) return {error: {code: "THEME_NOT_FOUND", details: {styleId}}};
        if (style.initiallyCreated) {
          return {error: {code: "THEME_NOT_CUSTOM", details: {styleId: String(style.id)}}};
        }
        if (styleInput == null || typeof styleInput !== "object") {
          return {error: {code: "THEME_STYLE_REQUIRED"}};
        }
        if (Object.keys(styleInput).length === 0) return {error: {code: "NO_CHANGES"}};
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        try {
          await applyThemeStyle(style, styleInput);
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_EDIT_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const after = f.changeStorage.getAutoSave();
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            theme: themeSummary(resolveTheme(f, styleId))
          }
        };
      });
    },

    async deleteTheme(styleId, confirm, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const style = resolveTheme(f, styleId);
        if (!style) return {error: {code: "THEME_NOT_FOUND", details: {styleId}}};
        if (style.initiallyCreated) {
          return {error: {code: "THEME_NOT_CUSTOM", details: {styleId: String(style.id)}}};
        }
        if (confirm !== "DELETE") return {error: {code: "CONFIRM_REQUIRED", details: {expected: "DELETE"}}};
        if (Array.isArray(style.filterEntries) && style.filterEntries.length > 0) {
          return {error: {code: "THEME_IN_USE", details: {styleId: String(style.id), entryCount: style.filterEntries.length}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        const targetId = String(style.id);
        try {
          f.changeStorage.deleteAllChangesWhere((change) =>
            !!(change && change.changeValue && String(change.changeValue.styleId || "") === targetId), true);
          const collection = themeCollection(f);
          if (collection && collection.styleToDetails[targetId]) delete collection.styleToDetails[targetId];
          f.changeStorage.updateLocalStorage();
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_DELETE_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const after = f.changeStorage.getAutoSave();
        const content = parseContent(after);
        const stillChanged = content && content.changeGroups
          ? content.changeGroups.some((group) => (group.groupChanges || []).some((change) =>
              change && change.changeValue && String(change.changeValue.styleId || "") === targetId
            ))
          : false;
        if (stillChanged || resolveTheme(f, targetId)) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_DELETE_FAILED" : "ROLLBACK_FAILED",
              details: {stillChanged, styleStillPresent: !!resolveTheme(f, targetId), rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            styleId: targetId
          }
        };
      });
    },

    async renameTheme(styleId, newName, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const style = resolveTheme(f, styleId);
        if (!style) return {error: {code: "THEME_NOT_FOUND", details: {styleId}}};
        if (style.initiallyCreated) {
          return {error: {code: "THEME_NOT_CUSTOM", details: {styleId: String(style.id)}}};
        }
        if (Array.isArray(style.filterEntries) && style.filterEntries.length > 0) {
          return {error: {code: "THEME_IN_USE", details: {styleId: String(style.id), entryCount: style.filterEntries.length}}};
        }
        const rawName = String(newName == null ? "" : newName).trim();
        if (rawName.length === 0 || rawName.length > 60 || rawName.indexOf("_") >= 0) {
          return {error: {code: "THEME_NAME_INVALID", details: {name: rawName}}};
        }
        const nextId = ".custom_" + rawName.toLowerCase();
        if (resolveTheme(f, nextId)) {
          return {error: {code: "THEME_EXISTS", details: {styleId: nextId}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        const oldId = String(style.id);
        const copy = themeSummary(style);
        try {
          await f.changeStorage.addAndApplyChange(
            "dynamic",
            DynamicChange.createChangeValue("manageStyleCombi", {styleId: nextId, operation: "add"}),
            null,
            null
          );
          const created = resolveTheme(f, nextId);
          if (!created) throw new Error("created theme is missing");
          await applyThemeStyle(created, {
            textColor: copy.style.textColor,
            borderColor: copy.style.borderColor,
            backgroundColor: copy.style.backgroundColor,
            fontSize: copy.style.fontSize,
            sound: copy.sound,
            effect: copy.effect,
            minimap: copy.minimap,
            disableDropSound: copy.disableDropSound
          });
          f.changeStorage.deleteAllChangesWhere((change) =>
            !!(change && change.changeValue && String(change.changeValue.styleId || "") === oldId), true);
          const collection = themeCollection(f);
          if (collection && collection.styleToDetails[oldId]) delete collection.styleToDetails[oldId];
          f.changeStorage.updateLocalStorage();
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_RENAME_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const renamed = resolveTheme(f, nextId);
        if (!renamed) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "THEME_RENAME_FAILED" : "ROLLBACK_FAILED",
              details: {styleId: nextId, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            theme: themeSummary(renamed)
          }
        };
      });
    },

    async listPublicFilters(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const limit = Math.max(1, Math.min(Number(input && input.limit) || 50, 100));
      const offset = Math.max(0, Number(input && input.offset) || 0);
      const text = input && input.query != null ? String(input.query).toLowerCase().trim() : "";
      const author = input && input.author != null ? String(input.author).toLowerCase().trim() : "";
      const minViews = Math.max(0, Number(input && input.minViews) || 0);
      const recentDays = Math.max(0, Number(input && input.recentDays) || 0);
      const wantedTags = Array.isArray(input && input.tags) ? input.tags.map(String) : [];
      const body = {
        is_preset: false,
        display_name_lower: text,
        user_name_lower: author,
        tags: wantedTags.map((tag) => (/^\d+$/.test(tag) ? Number(tag) : tag)),
        times_loaded: minViews
      };
      if (recentDays > 0) body.date_modified = Math.floor(Date.now() / 1000) - recentDays * 86400;
      const response = await new Promise((resolve) => {
        try {
          BackendFacade.sendRequest(
            "profileSaveStates/browse",
            JSON.stringify(body),
            (result) => resolve({result}),
            (error, status) => resolve({error: String(error), status}),
            null
          );
        } catch (error) {
          resolve({error: String(error && error.message ? error.message : error)});
        }
      });
      if (response.error) {
        return {error: {code: "PUBLIC_FILTER_LIST_FAILED", details: response}};
      }
      const raw = response.result;
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.value) ? raw.value : null);
      if (!list) {
        return {error: {code: "PUBLIC_FILTER_LIST_FAILED", details: {reason: "unexpected response"}}};
      }
      const gameType = typeof f.getGameType === "function" ? String(f.getGameType()) : "";
      const filters = list
        .filter((filter) => {
          const meta = filter && filter.meta_json_string ? filter.meta_json_string : {};
          const filterGame = meta.lastGameType ? String(meta.lastGameType) : "Poe1";
          return gameType === "" || filterGame === gameType;
        })
        .map((filter) => {
          const meta = filter.meta_json_string ? filter.meta_json_string : {};
          return {
            saveStateName: String(filter.save_state_name || ""),
            displayName: String(filter.display_name || filter.save_state_name || ""),
            userName: filter.user_name == null ? null : String(filter.user_name),
            dateModified: filter.date_modified == null ? null : Number(filter.date_modified),
            views: filter.times_loaded == null ? null : Number(filter.times_loaded),
            tags: Array.isArray(filter.tags) ? filter.tags.map(String) : [],
            description: meta.saveStateDescription == null ? null : String(meta.saveStateDescription),
            changeCount: meta.changeCount == null ? null : Number(meta.changeCount),
            isPublic: !!filter.is_public,
            gameType: meta.lastGameType ? String(meta.lastGameType) : "Poe1"
          };
        })
        .filter((filter) => filter.saveStateName.length > 0 &&
          (filter.views || 0) >= minViews &&
          (author.length === 0 || String(filter.userName || "").toLowerCase().includes(author)) &&
          (wantedTags.length === 0 || wantedTags.every((tag) => filter.tags.some((value) => String(value) === tag))))
        .sort((left, right) => (right.views || 0) - (left.views || 0))
        .slice(offset, offset + limit);
      return {
        revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
        filters
      };
    },

    async loadPublicFilter(name, expectedRevision, opId) {
      const found = await this.myFiltersGet(name);
      if (found.error) return found;
      return this.loadState(JSON.stringify(found.saveState), expectedRevision, opId);
    },

    async listPresets(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const scope = input && input.scope ? String(input.scope) : "official";
      if (["official", "public", "my"].indexOf(scope) < 0) {
        return {error: {code: "PRESET_SCOPE_INVALID", details: {scope}}};
      }
      if (scope === "my" && (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn())) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const limit = Math.max(1, Math.min(Number(input && input.limit) || 50, 100));
      const offset = Math.max(0, Number(input && input.offset) || 0);
      const text = input && input.query != null ? String(input.query).toLowerCase().trim() : "";
      const author = input && input.author != null ? String(input.author).toLowerCase().trim() : "";
      const minViews = Math.max(0, Number(input && input.minViews) || 0);
      const recentDays = Math.max(0, Number(input && input.recentDays) || 0);
      const wantedTags = Array.isArray(input && input.tags) ? input.tags.map(String) : [];
      const officialTag = typeof PresetBrowserUI !== "undefined" && typeof PresetBrowserUI.getTagByName === "function"
        ? PresetBrowserUI.getTagByName("official")
        : null;
      const body = {
        is_preset: true,
        display_name_lower: text,
        user_name_lower: author,
        tags: [],
        times_loaded: minViews
      };
      for (const tag of wantedTags) {
        const numeric = /^\d+$/.test(tag) ? Number(tag) : tag;
        if (body.tags.indexOf(numeric) < 0) body.tags.push(numeric);
      }
      if (scope === "official" && officialTag && officialTag.tagID != null && body.tags.indexOf(officialTag.tagID) < 0) {
        body.tags.push(officialTag.tagID);
      }
      if (scope === "public" && officialTag && officialTag.tagID != null) {
        body.illegalTags = [officialTag.tagID];
      }
      if (recentDays > 0) {
        body.date_modified = Math.floor(Date.now() / 1000) - recentDays * 86400;
      }
      if (scope === "my") {
        body.access_token = PoeOAuthUtils.token;
      }
      const path = scope === "my" ? "profileSaveStates/getAll" : "profileSaveStates/browse";
      const response = await new Promise((resolve) => {
        try {
          BackendFacade.sendRequest(
            path,
            JSON.stringify(body),
            (result) => resolve({result}),
            (error, status) => resolve({error: String(error), status}),
            null
          );
        } catch (error) {
          resolve({error: String(error && error.message ? error.message : error)});
        }
      });
      if (response.error) {
        return {error: {code: "PRESET_LIST_FAILED", details: response}};
      }
      const raw = response.result;
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.value) ? raw.value : null);
      if (!list) {
        return {error: {code: "PRESET_LIST_FAILED", details: {reason: "unexpected response", keys: raw ? Object.keys(raw) : []}}};
      }
      const gameType = typeof f.getGameType === "function" ? String(f.getGameType()) : "";
      const presets = list
        .filter((preset) => {
          const meta = preset && preset.meta_json_string ? preset.meta_json_string : {};
          const presetGame = meta.lastGameType ? String(meta.lastGameType) : "Poe1";
          return gameType === "" || presetGame === gameType;
        })
        .map((preset) => {
          const meta = preset.meta_json_string ? preset.meta_json_string : {};
          return {
            saveStateName: String(preset.save_state_name || ""),
            displayName: String(preset.display_name || preset.save_state_name || ""),
            userName: preset.user_name == null ? null : String(preset.user_name),
            dateModified: preset.date_modified == null ? null : Number(preset.date_modified),
            views: preset.times_loaded == null ? null : Number(preset.times_loaded),
            iterationCount: preset.iteration_count == null ? 0 : Number(preset.iteration_count),
            tags: Array.isArray(preset.tags) ? preset.tags.map(String) : [],
            description: meta.saveStateDescription == null ? null : String(meta.saveStateDescription),
            changeCount: meta.changeCount == null ? null : Number(meta.changeCount),
            isPublic: !!preset.is_public,
            gameType: meta.lastGameType ? String(meta.lastGameType) : "Poe1"
          };
        })
        .filter((preset) => preset.saveStateName.length > 0 &&
          (preset.views || 0) >= minViews &&
          (author.length === 0 || String(preset.userName || "").toLowerCase().includes(author)) &&
          (wantedTags.length === 0 || wantedTags.every((tag) => preset.tags.some((value) => String(value) === tag))))
        .sort((left, right) => (right.views || 0) - (left.views || 0))
        .slice(offset, offset + limit);
      return {
        revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
        scope,
        presets
      };
    },

    async applyPreset(presetId, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const id = String(presetId == null ? "" : presetId);
        if (id.length === 0) return {error: {code: "PRESET_ID_REQUIRED"}};
        if (typeof PresetManager === "undefined" || !f.changeStorage.changeGroupManager) {
          return {error: {code: "PRESET_UI_UNAVAILABLE"}};
        }
        const active = f.changeStorage.changeGroupManager.getPresetIds();
        if (active.indexOf(id) >= 0) {
          return {error: {code: "PRESET_ALREADY_ACTIVE", details: {presetId: id}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        try {
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("PRESET_APPLY_TIMEOUT")), 120000);
            try {
              f.changeStorage.addPresetViaId(id, () => {
                clearTimeout(timeout);
                resolve(null);
              });
            } catch (error) {
              clearTimeout(timeout);
              reject(error);
            }
          });
          const started = Date.now();
          while (Date.now() - started < 60000) {
            if (!f.changeStorage.isCurrentlyLoadingSaveState && f.isLoaded) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "PRESET_APPLY_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const after = f.changeStorage.getAutoSave();
        const activeAfter = f.changeStorage.changeGroupManager.getPresetIds();
        if (activeAfter.indexOf(id) < 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "PRESET_APPLY_FAILED" : "ROLLBACK_FAILED",
              details: {presetId: id, active: activeAfter, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            presetId: id,
            activePresets: activeAfter
          }
        };
      });
    },

    async removePreset(presetId, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const id = String(presetId == null ? "" : presetId);
        if (id.length === 0) return {error: {code: "PRESET_ID_REQUIRED"}};
        const manager = f.changeStorage.changeGroupManager;
        if (!manager || typeof manager.removeGroupById !== "function") {
          return {error: {code: "PRESET_UI_UNAVAILABLE"}};
        }
        const active = manager.getPresetIds();
        if (active.indexOf(id) < 0) {
          return {error: {code: "PRESET_NOT_ACTIVE", details: {presetId: id}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        try {
          manager.removeGroupById(id);
          await f.changeStorage.applyPresets();
          const started = Date.now();
          while (Date.now() - started < 60000) {
            if (!f.changeStorage.isCurrentlyLoadingSaveState && f.isLoaded) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "PRESET_REMOVE_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const activeAfter = manager.getPresetIds();
        if (activeAfter.indexOf(id) >= 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "PRESET_REMOVE_FAILED" : "ROLLBACK_FAILED",
              details: {presetId: id, active: activeAfter, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            presetId: id,
            activePresets: activeAfter
          }
        };
      });
    },

    listActivePresets() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const manager = f.changeStorage.changeGroupManager;
      if (!manager || typeof manager.getPresetIds !== "function") {
        return {error: {code: "PRESET_UI_UNAVAILABLE"}};
      }
      const groups = Array.isArray(manager.storage && manager.storage.changeGroups)
        ? manager.storage.changeGroups
        : [];
      const meta = new Map();
      for (const group of groups) {
        const preset = group && group.presetDataObj ? group.presetDataObj : null;
        if (!preset) continue;
        const id = String(preset.save_state_name || "");
        if (id.length === 0) continue;
        meta.set(id, {
          saveStateName: id,
          displayName: String(preset.display_name || id),
          isHidden: !!group.isHidden,
          changeCount: Array.isArray(group.changes) ? group.changes.length : 0
        });
      }
      const decorate = (id) => meta.get(String(id)) || {saveStateName: String(id), displayName: String(id), isHidden: false, changeCount: 0};
      return {
        revision: null,
        allPresets: manager.getPresetIds(false, false).map(decorate),
        activePresets: manager.getPresetIds(false, true).map(decorate),
        hiddenPresets: manager.getPresetIds(true).map(decorate)
      };
    },

    async reorderPresets(orderedIds, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const manager = f.changeStorage.changeGroupManager;
        if (!manager || typeof manager.applyPresetOrder !== "function") {
          return {error: {code: "PRESET_UI_UNAVAILABLE"}};
        }
        const wanted = Array.isArray(orderedIds) ? orderedIds.map(String) : [];
        if (wanted.length === 0) return {error: {code: "PRESET_ORDER_REQUIRED"}};
        const current = manager.getPresetIds(false, false).map(String);
        if (wanted.length !== current.length || wanted.some((id) => current.indexOf(id) < 0)) {
          return {error: {code: "PRESET_ORDER_INVALID", details: {expected: current, got: wanted}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        const previousOrder = current.slice();
        try {
          manager.applyPresetOrder(wanted);
        } catch (error) {
          return {error: {code: "PRESET_ORDER_FAILED", message: String(error && error.message ? error.message : error)}};
        }
        const afterOrder = manager.getPresetIds(false, false).map(String);
        if (afterOrder.join("\u0000") !== wanted.join("\u0000")) {
          try { manager.applyPresetOrder(previousOrder); } catch (error) { /* best effort */ }
          return {error: {code: "PRESET_ORDER_FAILED", details: {expected: wanted, actual: afterOrder}}};
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            order: afterOrder
          }
        };
      });
    },

    async setPresetHidden(presetId, hidden, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const id = String(presetId == null ? "" : presetId);
        if (id.length === 0) return {error: {code: "PRESET_ID_REQUIRED"}};
        const manager = f.changeStorage.changeGroupManager;
        const groups = manager && manager.storage && Array.isArray(manager.storage.changeGroups)
          ? manager.storage.changeGroups
          : null;
        if (!groups) return {error: {code: "PRESET_UI_UNAVAILABLE"}};
        const group = groups.find((candidate) =>
          candidate && candidate.presetDataObj && String(candidate.presetDataObj.save_state_name) === id);
        if (!group) return {error: {code: "PRESET_NOT_ACTIVE", details: {presetId: id}}};
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        const previous = !!group.isHidden;
        group.isHidden = !!hidden;
        try {
          await f.changeStorage.applyPresets();
          const started = Date.now();
          while (Date.now() - started < 60000) {
            if (!f.changeStorage.isCurrentlyLoadingSaveState && f.isLoaded) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        } catch (error) {
          group.isHidden = previous;
          try { await f.changeStorage.applyPresets(); } catch (restoreError) { /* best effort */ }
          return {
            error: {
              code: "PRESET_HIDE_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {presetId: id, hidden: previous}
            }
          };
        }
        const nowHidden = manager.getPresetIds(true).map(String).indexOf(id) >= 0;
        if (nowHidden !== !!hidden) {
          group.isHidden = previous;
          try { await f.changeStorage.applyPresets(); } catch (restoreError) { /* best effort */ }
          return {error: {code: "PRESET_HIDE_FAILED", details: {presetId: id, expectedHidden: !!hidden, actualHidden: nowHidden}}};
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            presetId: id,
            hidden: !!hidden,
            activePresets: manager.getPresetIds(false, true).map(String),
            hiddenPresets: manager.getPresetIds(true).map(String)
          }
        };
      });
    },

    async updatePresetMetadata(presetId, patch, expectedIterationCount, confirm, opId) {
      return withOperation(opId, async () => {
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        if (confirm !== "UPDATE") return {error: {code: "CONFIRM_REQUIRED", details: {expected: "UPDATE"}}};
        if (typeof ProfileSaveStateEditingUI === "undefined") {
          return {error: {code: "PRESET_UI_UNAVAILABLE"}};
        }
        const id = String(presetId == null ? "" : presetId);
        if (id.length === 0) return {error: {code: "PRESET_ID_REQUIRED"}};
        const fresh = await this.presetGet(id);
        if (fresh.error) return fresh;
        const existing = fresh.saveState;
        if (!existing) return {error: {code: "PRESET_NOT_FOUND", details: {presetId: id}}};
        if (expectedIterationCount != null && Number(existing.iteration_count) !== expectedIterationCount) {
          return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}};
        }
        const target = JSON.parse(JSON.stringify(existing));
        target.isNull = false;
        target.is_preset = 1;
        if (patch.displayName != null) {
          target.display_name = String(patch.displayName);
          target.display_name_lower = String(patch.displayName).toLowerCase();
        }
        if (patch.description != null) {
          target.meta_json_string = Object.assign({}, target.meta_json_string, {
            saveStateDescription: String(patch.description)
          });
        }
        if (Array.isArray(patch.tags)) {
          target.tags = patch.tags.map((tag) => Number(tag)).filter((tag) => Number.isInteger(tag) && tag >= 0);
        }
        if (patch.isPublic != null) target.is_public = patch.isPublic ? 1 : 0;
        let uiError = null;
        try {
          await ProfileSaveStateEditingUI.updateSaveState(target, true, false);
        } catch (error) {
          uiError = String(error && error.message ? error.message : error);
        }
        let verified = null;
        for (let attempt = 0; attempt < 10 && verified == null; attempt++) {
          const check = await this.presetGet(id);
          if (!check.error && check.saveState) {
            const state = check.saveState;
            const meta = state.meta_json_string || {};
            const matches =
              (patch.displayName == null || String(state.display_name) === String(patch.displayName)) &&
              (patch.description == null || String(meta.saveStateDescription == null ? "" : meta.saveStateDescription) === String(patch.description)) &&
              (patch.isPublic == null || !!state.is_public === !!patch.isPublic) &&
              (!Array.isArray(patch.tags) || JSON.stringify((state.tags || []).map(String)) === JSON.stringify(patch.tags.map(String)));
            if (matches) verified = state;
          }
          if (verified == null) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!verified) {
          return {error: {code: "PRESET_UPDATE_FAILED", message: uiError || "preset did not update", details: {presetId: id}}};
        }
        return {
          data: {
            presetId: id,
            displayName: String(verified.display_name || id),
            description: verified.meta_json_string && verified.meta_json_string.saveStateDescription != null
              ? String(verified.meta_json_string.saveStateDescription)
              : null,
            tags: Array.isArray(verified.tags) ? verified.tags.map(String) : [],
            isPublic: !!verified.is_public,
            iterationCount: Number(verified.iteration_count) || 0
          }
        };
      });
    },

    async presetSharing(presetId) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const id = String(presetId == null ? "" : presetId);
      if (id.length === 0) return {error: {code: "PRESET_ID_REQUIRED"}};
      const fresh = await this.presetGet(id);
      if (fresh.error) return fresh;
      const state = fresh.saveState;
      if (!state) return {error: {code: "PRESET_NOT_FOUND", details: {presetId: id}}};
      let link = null;
      if (typeof ProfileSaveStateElementUI !== "undefined" &&
          typeof ProfileSaveStateElementUI.generateSharingLink === "function") {
        try { link = String(ProfileSaveStateElementUI.generateSharingLink(state) || ""); } catch (error) { link = null; }
      }
      if (!link) return {error: {code: "PRESET_SHARING_UNAVAILABLE"}};
      return {
        presetId: id,
        displayName: String(state.display_name || id),
        isPublic: !!state.is_public,
        link
      };
    },

    listRuleTemplates(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const dictionary = f.commandManager ? f.commandManager.entryBuilderDictionary : null;
      if (!dictionary) return {error: {code: "RULE_TEMPLATES_UNAVAILABLE"}};
      const query = input && input.query != null ? String(input.query).toLowerCase() : "";
      const limit = Math.max(1, Math.min(Number(input && input.limit) || 100, 500));
      const offset = Math.max(0, Number(input && input.offset) || 0);
      const all = Object.keys(dictionary).map((key) => {
        const builder = dictionary[key] || {};
        return {
          key,
          name: String(builder.name || key),
          internal: key.startsWith("?"),
          priorityIndex: builder.priorityIndex == null ? null : Number(builder.priorityIndex),
          defaultTarget: builder.defaultTarget == null ? null : builder.defaultTarget,
          targets: Array.isArray(builder.targets) ? builder.targets : [],
          tierListGroup: builder.tierListGroup == null ? null : builder.tierListGroup,
          integrationData: builder.integrationData && typeof builder.integrationData === "object"
            ? Object.keys(builder.integrationData)
            : []
        };
      }).filter((template) =>
        query.length === 0 || (template.key + " " + template.name).toLowerCase().indexOf(query) >= 0);
      return {
        revision: null,
        total: all.length,
        templates: all.slice(offset, offset + limit)
      };
    },

    listSaveStateIcons() {
      if (typeof ProfileSaveStateEditingUI === "undefined" ||
          !Array.isArray(ProfileSaveStateEditingUI.customSaveStateIcons)) {
        return {error: {code: "SAVE_STATE_ICONS_UNAVAILABLE"}};
      }
      const icons = ProfileSaveStateEditingUI.customSaveStateIcons.map(String);
      return {count: icons.length, icons};
    },

    listPresetTags() {
      const raw = typeof PresetBrowserUI !== "undefined" && PresetBrowserUI.allTags ? PresetBrowserUI.allTags : null;
      if (!raw || typeof raw !== "object") return {error: {code: "PRESET_TAGS_UNAVAILABLE"}};
      const tags = Object.keys(raw).map((key) => {
        const tag = raw[key] || {};
        return {
          tagID: tag.tagID == null ? Number(key) : Number(tag.tagID),
          name: String(tag.name || key),
          category: tag.category == null ? null : String(tag.category),
          isAdminOnly: !!tag.isAdminOnly
        };
      }).sort((left, right) => left.tagID - right.tagID);
      return {count: tags.length, tags};
    },

    listGames() {
      const f = app();
      return {
        current: typeof f.getGameType === "function" ? String(f.getGameType()) : null,
        games: [
          {id: "Poe1", name: "Path of Exile 1"},
          {id: "Poe2", name: "Path of Exile 2"}
        ]
      };
    },

    async setGame(game, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        const wanted = String(game == null ? "" : game);
        if (wanted !== "Poe1" && wanted !== "Poe2") {
          return {error: {code: "GAME_INVALID", details: {game: wanted}}};
        }
        const beforeGame = String(f.getGameType());
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        if (beforeGame === wanted) {
          return {data: {beforeRevision, revision: beforeRevision, previousGame: beforeGame, game: wanted}};
        }
        try {
          f.updateCoreDataValues(wanted);
        } catch (error) {
          return {error: {code: "GAME_SWITCH_FAILED", message: String(error && error.message ? error.message : error)}};
        }
        const now = String(f.getGameType());
        if (now !== wanted) {
          try { f.updateCoreDataValues(beforeGame); } catch (error) { /* best effort */ }
          return {error: {code: "GAME_SWITCH_FAILED", details: {expected: wanted, actual: now}}};
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
            previousGame: beforeGame,
            game: now
          }
        };
      });
    },

    exportOptionFile() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const input = f.optionData && f.optionData.inputFile ? f.optionData.inputFile : null;
      if (!input) return {error: {code: "OPTION_FILE_UNAVAILABLE"}};
      let text = typeof input.raw === "string" ? input.raw : null;
      if (text == null && Array.isArray(input.lineArray)) text = input.lineArray.join("\n");
      if (text == null || text.length === 0) return {error: {code: "OPTION_FILE_UNAVAILABLE"}};
      return {
        fileName: input.path ? String(input.path) : "option.options",
        text
      };
    },

    async importOptionFile(text, expectedRevision, opId) {
      return withOperation(opId, async () => {
        const f = app();
        const gate = requireLoaded(f);
        if (gate) return gate;
        if (typeof text !== "string" || text.trim().length === 0) {
          return {error: {code: "OPTION_TEXT_REQUIRED"}};
        }
        if (text.length > 5_000_000) {
          return {error: {code: "OPTION_FILE_TOO_LARGE", details: {length: text.length}}};
        }
        if (text.indexOf("Info_OptionVersion") < 0 && text.indexOf("TierListToolBar") < 0) {
          return {error: {code: "OPTION_TEXT_INVALID", details: {reason: "no option-file header found"}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (expectedRevision != null && expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        try {
          const requested = new RequestedFile(true);
          requested.raw = text;
          requested.breakFile();
          await f.reloadAll({customizerOptionFile: requested});
          const started = Date.now();
          while (Date.now() - started < 120000) {
            if (f.isLoaded && !f.changeStorage.isCurrentlyLoadingSaveState) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          f.changeStorage.updateLocalStorage();
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "OPTION_IMPORT_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.stack ? error.stack : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        const after = f.changeStorage.getAutoSave();
        const lineCount = f.optionData && f.optionData.inputFile && Array.isArray(f.optionData.inputFile.lineArray)
          ? f.optionData.inputFile.lineArray.length
          : 0;
        if (lineCount === 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "OPTION_IMPORT_FAILED" : "ROLLBACK_FAILED",
              details: {lineCount, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            lineCount
          }
        };
      });
    },

    async importFilterText(text, options) {
      const opts = options || {};
      return withOperation(opts.opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        if (f.fileSelectionHandler && f.fileSelectionHandler.isSwappingBaseFilter &&
            !f.changeStorage.isCurrentlyLoadingSaveState) {
          // A previous base-filter swap can leave this flag set if its loader
          // rejected after the document had already settled. Treat a settled
          // page as not swapping so the import is not refused forever.
          f.fileSelectionHandler.isSwappingBaseFilter = false;
        }
        if (typeof text !== "string" || text.trim().length === 0) {
          return {error: {code: "IMPORT_TEXT_REQUIRED"}};
        }
        if (!/^(Show|Hide)\b/m.test(text)) {
          return {error: {code: "IMPORT_TEXT_INVALID", details: {reason: "no Show/Hide rule found"}}};
        }
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        if (!before) return {error: {code: "STATE_INVALID", message: "no autosave"}};
        const beforeRevision = await sha256(canonicalJson(before));
        if (opts.expectedRevision != null && opts.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        let importError = null;
        let entryCount = 0;
        try {
          // Build the custom base directly instead of going through the
          // customizer-tree loader. FilterBlade's Custom branch reuses the
          // previous option file, whose rule builders reference waypoints that
          // do not exist in an uploaded filter ("no target found"). A custom
          // base has no option-driven customization, so parsing the filter and
          // swapping filterData is the supported data path.
          const requested = new RequestedFile(false);
          requested.raw = prepareImportFilterText(text);
          requested.breakFile();
          const filter = new Filter(requested, FileSelectionHandler.getParamsForFilterStrictnessGen());
          filter.init();
          entryCount = filter.filterEntries ? filter.filterEntries.length : 0;
          if (entryCount === 0) throw new Error("custom filter produced no entries");
          f.filterData = filter;
          f.isLoaded = true;
          if (f.fileSelectionHandler) {
            f.fileSelectionHandler.currentFilter = "Custom";
            f.fileSelectionHandler.currentStrictness = {
              name: "Soft",
              isCustom: true,
              description: "Custom",
              version: 1
            };
            f.fileSelectionHandler.currentStyle = {name: "Normal", description: "Custom"};
            f.fileSelectionHandler.isSwappingBaseFilter = false;
          }
          if (f.customizeTree) f.customizeTree.isLoaded = false;
          if (f.changeStorage.setCurrentlyActiveSaveState) {
            f.changeStorage.setCurrentlyActiveSaveState(null);
          }
          // Change groups from the previous base reference entries that no
          // longer exist; drop them before serializing.
          if (typeof f.changeStorage.clearStorage === "function") {
            f.changeStorage.clearStorage(false);
          }
          f.changeStorage.updateLocalStorage();
        } catch (error) {
          importError = String(error && error.stack ? error.stack : error);
        }
        const current = f.fileSelectionHandler && f.fileSelectionHandler.getCurrentFilterObject
          ? f.fileSelectionHandler.getCurrentFilterObject()
          : null;
        const filterName = current && current.filterBranch ? String(current.filterBranch.name) : "";
        const after = f.changeStorage.getAutoSave();
        if (importError != null || filterName !== "Custom" || entryCount === 0 || !after || !after.saveStateContent) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "IMPORT_FAILED" : "ROLLBACK_FAILED",
              message: importError || "custom filter did not load",
              details: {
                filterName,
                entryCount,
                rolledBack: restored.ok,
                restoreError: restored.message
              }
            }
          };
        }
        const strictness = current && current.strictness && current.strictness.name
          ? String(current.strictness.name)
          : "";
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            filterName,
            strictness,
            entryCount,
            warning: strictness === "Soft"
              ? "custom base exposes only the Soft strictness; use fb_export_strictness"
              : null
          }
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
      const seenTargets = new Set();
      for (const edit of edits) {
        const target = resolveEditTarget(f, edit);
        if (target.error) return target;
        const {item, entry, names} = target;
        const targetId = String(entry.entryId);
        if (seenTargets.has(targetId)) {
          return {error: {code: "DUPLICATE_TARGET", details: {entryId: targetId}}};
        }
        seenTargets.add(targetId);
        if (!entry.isActive_ForUser() && !options.allowInactive) {
          return {
            error: {
              code: isCustomRule(entry) ? "CUSTOM_RULE_INACTIVE" : "RULE_INACTIVE",
              details: {id: target.key, reason: entry.getStrictnessInfo()}
            }
          };
        }
        const style = edit.style || null;
        const styleKeys = style ? Object.keys(style) : [];
        if (styleKeys.length === 0 && !edit.visibility) {
          return {error: {code: "EDIT_EMPTY", details: {id: target.key}}};
        }
        if (style && style.styleCombo != null) {
          const individual = INDIVIDUAL_APPEARANCE.filter((key) => own(style, key));
          if (individual.length > 0) {
            return {
              error: {
                code: "STYLE_COMBO_CONFLICT",
                details: {id: target.key, fields: individual}
              }
            };
          }
          if (!styleComboExists(style.styleCombo)) {
            return {
              error: {
                code: "STYLE_COMBO_NOT_FOUND",
                details: {id: target.key, styleCombo: style.styleCombo}
              }
            };
          }
        }
        if (style && !own(style, "styleCombo")) {
          const individual = INDIVIDUAL_APPEARANCE.filter((key) => own(style, key));
          const activeCombo = styleComboOf(entry);
          if (individual.length > 0 && activeCombo != null) {
            return {
              error: {
                code: "STYLE_COMBO_ACTIVE",
                details: {id: target.key, styleCombo: activeCombo, fields: individual}
              }
            };
          }
        }
        const invalidAppearance = validateAppearanceStyle(style);
        if (invalidAppearance) return {error: invalidAppearance};
        planned.push({...target, edit, item, entry, names});
      }

      const effectiveBefore = new Map();
      for (const {entry, names} of planned) {
        const style = styleOf(entry);
        const values = {
          SetTextColor: style.textColor,
          SetBorderColor: style.borderColor,
          SetBackgroundColor: style.backgroundColor,
          SetFontSize: style.fontSize,
          ShowHide: safeDynamic(entry, "ShowHide"),
          PlayAlertSound: safeDynamic(entry, "PlayAlertSound"),
          PlayAlertSoundPositional: safeDynamic(entry, "PlayAlertSoundPositional"),
          CustomAlertSound: safeDynamic(entry, "CustomAlertSound"),
          CommunitySound: safeDynamic(entry, "CommunitySound"),
          PlayEffect: safeDynamic(entry, "PlayEffect"),
          MinimapIcon: safeDynamic(entry, "MinimapIcon"),
          DisableDropSound: safeDynamic(entry, "DisableDropSound"),
          UsedEntryStyleCombi: styleComboOf(entry)
        };
        for (const name of names) {
          for (const [ident, value] of Object.entries(values)) {
            effectiveBefore.set(name + "|" + ident, value);
          }
        }
      }

      const allowed = new Set();
      const allow = (names, properties) => {
        for (const name of names) {
          for (const property of properties) allowed.add(name + "|" + property);
        }
      };
      try {
        for (const {edit, item, entry, names} of planned) {
          const style = edit.style || null;
          const ve = new VisualEditor(entry, item ? [item] : [], "");
          ve.getValuesFromFilterEntry();
          if (style) {
            if (own(style, "styleCombo") && style.styleCombo != null) {
              await ve.set_Value(9, String(style.styleCombo));
              allow(names, APPEARANCE_PROPERTIES);
            } else {
              if (own(style, "styleCombo")) {
                await ve.set_Value(9, null);
                allow(names, APPEARANCE_PROPERTIES);
              }
              if (own(style, "textColor")) {
                await ve.set_Value(0, style.textColor == null ? null : normalizeColor(style.textColor));
                allow(names, ["textColor"]);
              }
              if (own(style, "borderColor")) {
                await ve.set_Value(1, style.borderColor == null ? null : normalizeColor(style.borderColor));
                allow(names, ["borderColor"]);
              }
              if (own(style, "backgroundColor")) {
                await ve.set_Value(2, style.backgroundColor == null ? null : normalizeColor(style.backgroundColor));
                allow(names, ["backgroundColor"]);
              }
              if (own(style, "fontSize")) {
                await ve.set_Value(3, style.fontSize == null ? null : style.fontSize);
                allow(names, ["fontSize"]);
              }
              if (own(style, "sound")) {
                await ve.set_Value(4, normalizeSoundInput(style.sound));
                allow(names, ["sound"]);
              }
              if (own(style, "effect")) {
                await ve.set_Value(7, normalizeEffectInput(style.effect));
                allow(names, ["effect"]);
              }
              if (own(style, "minimap")) {
                await ve.set_Value(6, normalizeMinimapInput(style.minimap));
                allow(names, ["minimap"]);
              }
              if (own(style, "disableDropSound")) {
                await ve.set_Value(8, style.disableDropSound == null ? null : style.disableDropSound === true);
                allow(names, ["disableDropSound"]);
              }
            }
          }
          if (edit.visibility) {
            await ve.set_Value(5, edit.visibility);
            allow(names, ["visibility"]);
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

    async applyCustomRuleEdits(ops, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "CUSTOMIZER_NOT_LOADED", details: loadedState(f)}};
        const gate = requireLoaded(f);
        if (gate) return gate;
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        if (!before) return {error: {code: "STATE_INVALID", message: "no autosave"}};
        const beforeRevision = await sha256(canonicalJson(before));
        if (!options || options.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        if (!Array.isArray(ops) || ops.length === 0) return {error: {code: "OPS_REQUIRED"}};
        if (ops.some((op) => op && op.op === "add")) {
          if (ops.length !== 1) return {error: {code: "ADD_BATCH_UNSUPPORTED"}};
          return await addCustomRule(f, before, beforeRevision, ops[0], options);
        }
        if (ops.some((op) => op && op.op === "clone")) {
          if (ops.length !== 1) return {error: {code: "CLONE_BATCH_UNSUPPORTED"}};
          return await cloneCustomRule(f, before, beforeRevision, ops[0], options);
        }
        if (ops.some((op) => op && op.op === "remove")) {
          if (ops.length !== 1) return {error: {code: "REMOVE_BATCH_UNSUPPORTED"}};
          return await removeCustomRule(f, before, beforeRevision, ops[0], options);
        }

        const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
        const targets = targetMap(before);
        const sections = sectionMap(entries, targets);
        const deltas = deltaKeys(before);
        const beforeStates = customRuleEditStates(f, deltas, sections, targets);
        const planned = [];
        const seen = new Set();
        const conditionSeen = new Map();
        for (const op of ops) {
          if (!op || typeof op !== "object" || typeof op.op !== "string") {
            return {error: {code: "OPS_INVALID"}};
          }
          const isCondition = op.op === "setCondition" || op.op === "removeCondition";
          if (!isCondition && op.op !== "rename" && op.op !== "setTarget" && op.op !== "setPriority") {
            return {error: {code: "OPS_INVALID", details: {op: op.op}}};
          }
          const resolved = customRuleFor(f, op.entryId);
          if (resolved.error) return resolved;
          const entry = resolved.entry;
          if (!options.allowInactive && typeof entry.isActive_ForUser === "function" && !entry.isActive_ForUser()) {
            return {
              error: {
                code: "CUSTOM_RULE_INACTIVE",
                details: {entryId: String(entry.entryId), reason: entry.getStrictnessInfo ? entry.getStrictnessInfo() : null}
              }
            };
          }
          if (isCondition) {
            const target = conditionTarget(entry, op);
            if (target.error) return target;
            const key = String(entry.entryId) + "|condition|" + op.ident + "|" + target.identIndex;
            if (conditionSeen.has(key)) {
              const prior = conditionSeen.get(key);
              if (prior !== op.op) {
                return {error: {code: "CONDITION_BATCH_CONFLICT", details: {entryId: String(entry.entryId), ident: op.ident, identIndex: target.identIndex}}};
              }
              return {error: {code: "DUPLICATE_TARGET", details: {entryId: String(entry.entryId), ident: op.ident, identIndex: target.identIndex}}};
            }
            conditionSeen.set(key, op.op);
            const change = conditionChangeValue(entry, op, target);
            if (change.error) return change;
            planned.push({op, entry, condition: {...target, identifier: change.identifier, newValue: change.newValue, expected: change.expected}});
            continue;
          }
          const key = String(entry.entryId) + "|" + op.op;
          if (seen.has(key)) return {error: {code: "DUPLICATE_TARGET", details: {entryId: String(entry.entryId), op: op.op}}};
          seen.add(key);
          const change = metadataChangeValue(op);
          if (change.error) return change;
          if (op.op === "setTarget") {
            const waypoints = f.filterData && f.filterData.waypoints;
            const waypoint = waypoints && typeof waypoints.getByID === "function" ? waypoints.getByID(op.waypointId) : null;
            if (!waypoint) return {error: {code: "WAYPOINT_NOT_FOUND", details: {waypointId: op.waypointId}}};
          }
          planned.push({op, entry, change});
        }

        const beforeNormal = nonConditionalChangeSignature(before);
        const metadataOps = planned.filter((item) => !item.condition);
        const conditionSets = planned.filter((item) => item.condition && item.op.op === "setCondition");
        const conditionRemovals = planned
          .filter((item) => item.condition && item.op.op === "removeCondition")
          .sort((left, right) => right.condition.identIndex - left.condition.identIndex);
        const ordered = [...metadataOps, ...conditionSets, ...conditionRemovals];
        const expectedStates = new Map();
        for (const [entryId, state] of beforeStates) {
          expectedStates.set(entryId, {...state, conditions: state.conditions.slice()});
        }
        for (const item of ordered) {
          const entryId = String(item.entry.entryId);
          const state = expectedStates.get(entryId);
          if (!state) continue;
          if (item.condition) {
            applyExpectedCondition(state.conditions, item.op, item.condition);
          } else if (item.op.op === "rename") {
            state.name = item.change.value;
          } else if (item.op.op === "setTarget") {
            state.targetWaypoint = item.change.value;
          } else if (item.op.op === "setPriority") {
            state.priority = item.change.value;
          }
        }
        if (options.dryRun && ordered.every((item) => !item.condition)) {
          const changes = ordered.map((item) => {
            const entryId = String(item.entry.entryId);
            const beforeState = beforeStates.get(entryId);
            const afterState = expectedStates.get(entryId);
            if (item.op.op === "rename") {
              return {entryId, property: "name", from: beforeState ? beforeState.name : null, to: afterState ? afterState.name : null};
            }
            if (item.op.op === "setTarget") {
              return {entryId, property: "target", from: beforeState ? beforeState.targetWaypoint : null, to: afterState ? afterState.targetWaypoint : null};
            }
            return {entryId, property: "priority", from: beforeState ? beforeState.priority : null, to: afterState ? afterState.priority : null};
          });
          return {
            data: {
              beforeRevision,
              revision: beforeRevision,
              changes,
              dryRun: true,
              saveState: before
            }
          };
        }
        try {
          for (const item of ordered) {
            const identifier = item.condition
              ? item.condition.identifier
              : {identifier: item.change.ident, mode: "normal", index: 1, version: 3, isReal: false};
            const newValue = item.condition ? item.condition.newValue : item.change.newValue;
            const changeValue = ConditionalChange.createChangeValue(
              String(item.entry.entryId),
              identifier,
              newValue
            );
            await f.changeStorage.addAndApplyChange("conditional", changeValue, item.entry);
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

        const failPostcondition = async (details) => {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              details: {...details, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        };
        let after;
        let afterRevision;
        let changes;
        try {
          after = f.changeStorage.getAutoSave();
          afterRevision = await sha256(canonicalJson(after));
          const afterTargets = targetMap(after);
          const afterSections = sectionMap(entries, afterTargets);
          const afterDeltas = deltaKeys(after);
          const afterStates = customRuleEditStates(f, afterDeltas, afterSections, afterTargets);
          const targetIds = new Set();
          for (const item of planned) targetIds.add(String(item.entry.entryId));
          const normalizedExpected = new Map();
          for (const [entryId, state] of expectedStates) {
            normalizedExpected.set(entryId, {...state, conditions: normalizeConditionList(state.conditions)});
          }
          for (const entryId of targetIds) {
            const expected = normalizedExpected.get(entryId);
            const afterState = afterStates.get(entryId);
            const actual = afterState ? {...afterState, conditions: normalizeConditionList(afterState.conditions)} : null;
            if (!expected || !actual || !sameJson(expected, actual)) {
              return await failPostcondition({entryId, expected, actual});
            }
          }
          changes = [];
          for (const item of planned) {
            const entryId = String(item.entry.entryId);
            const beforeState = beforeStates.get(entryId);
            const afterState = afterStates.get(entryId);
            if (!beforeState || !afterState) return await failPostcondition({entryId, reason: "state missing"});
            if (item.condition) {
              const from = item.condition.occurrence ? item.condition.occurrence.value : null;
              const afterOccurrence = item.op.op === "removeCondition"
                ? null
                : (afterState.conditions.filter((condition) => condition.ident === item.op.ident)[item.condition.identIndex - 1] || null);
              const to = afterOccurrence ? afterOccurrence.value : null;
              changes.push({entryId, property: "condition", ident: item.op.ident, identIndex: item.condition.identIndex, from, to});
            } else {
              let property;
              let from;
              let to;
              if (item.op.op === "rename") {
                property = "name";
                from = beforeState.name;
                to = afterState.name;
              } else if (item.op.op === "setTarget") {
                property = "target";
                from = beforeState.targetWaypoint;
                to = afterState.targetWaypoint;
              } else {
                property = "priority";
                from = beforeState.priority;
                to = afterState.priority;
              }
              changes.push({entryId, property, from, to});
            }
          }

          for (const [entryId, beforeState] of beforeStates) {
            if (targetIds.has(entryId)) continue;
            if (!sameJson(beforeState, afterStates.get(entryId))) {
              return await failPostcondition({entryId, reason: "unrelated custom rule changed"});
            }
          }
          const changedEntries = changedConditionalEntries(before, after);
          for (const entryId of changedEntries) {
            if (!targetIds.has(entryId)) {
              return await failPostcondition({entryId, reason: "unrelated conditional change"});
            }
          }
          if (nonConditionalChangeSignature(after) !== beforeNormal) {
            return await failPostcondition({reason: "normal change appeared"});
          }
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              message: String(error && error.message ? error.message : error),
              details: {rolledBack: restored.ok, restoreError: restored.message}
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

    async applyTierStructureEdits(tierListId, ops, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        const gate = requireLoaded(f);
        if (gate) return gate;
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (!options || options.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        if (!Array.isArray(ops) || ops.length !== 1) {
          return {error: {code: "STRUCTURE_BATCH_UNSUPPORTED"}};
        }
        const op = ops[0];
        if (!op || typeof op !== "object" || ["addTier", "renameTier", "removeTier", "reorderTiers"].indexOf(op.op) < 0) {
          return {error: {code: "OPS_INVALID", details: {op: op && op.op}}};
        }
        const groupResult = tierGroupFor(f, tierListId);
        if (groupResult.error) return groupResult;
        const group = groupResult.group;
        const panels = groupResult.panels;
        let beforePlacements;
        let beforeLocks;
        try {
          beforePlacements = tierPanelPlacements(group);
          beforeLocks = tierPanelLocks(group);
        } catch (error) {
          return {
            error: {
              code: "TIER_LIST_NOT_EDITABLE",
              details: {reason: "lock state unavailable", message: String(error && error.message ? error.message : error)}
            }
          };
        }
        const applyName = async (entryId, entry, name) => {
          const identifier = {identifier: "CustomUserEntryDisplayName", mode: "normal", index: 1, version: 3, isReal: false};
          const changeValue = ConditionalChange.createChangeValue(String(entryId), identifier, {newName: name});
          await f.changeStorage.addAndApplyChange("conditional", changeValue, entry);
        };
        const placementProblems = () => {
          let afterPlacements;
          let afterLocks;
          try {
            afterPlacements = tierPanelPlacements(group);
            afterLocks = tierPanelLocks(group);
          } catch (error) {
            return [{reason: "postcondition unavailable", message: String(error && error.message ? error.message : error)}];
          }
          const problems = [];
          const bases = new Set([...beforePlacements.keys(), ...afterPlacements.keys()]);
          for (const baseType of bases) {
            const beforeSet = beforePlacements.get(baseType) || new Set();
            const afterSet = afterPlacements.get(baseType) || new Set();
            if ([...beforeSet].sort().join("|") !== [...afterSet].sort().join("|")) {
              problems.push({baseType, reason: "placement changed", before: [...beforeSet], after: [...afterSet]});
            }
          }
          const lockBases = new Set([...beforeLocks.keys(), ...afterLocks.keys()]);
          for (const baseType of lockBases) {
            if ((beforeLocks.get(baseType) || false) !== (afterLocks.get(baseType) || false)) {
              problems.push({baseType, reason: "lock changed", before: beforeLocks.get(baseType) || false, after: afterLocks.get(baseType) || false});
            }
          }
          return problems;
        };
        const fail = async (code, details) => {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? code : "ROLLBACK_FAILED",
              details: {...details, rolledBack: restored.ok, restoreError: restored.message}
            }
          };
        };

        if (op.op === "addTier") {
          const builderResult = tierBuilderFor(f, tierListId, op.builderName);
          if (builderResult.error) return builderResult;
          const builder = builderResult.builder;
          const adder = builder.elementAdder;
          if (!adder || typeof adder.addTier !== "function") {
            return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "addTier unavailable", builderName: String(builder.name)}}};
          }
          const name = op.name == null ? null : validRuleName(op.name);
          if (op.name != null && name == null) return {error: {code: "NAME_INVALID", details: {name: op.name}}};
          if (options.dryRun) {
            return {
              data: {
                beforeRevision,
                revision: beforeRevision,
                changes: [{
                  entryId: "",
                  property: "addTier",
                  from: null,
                  to: {name, tierListId: String(tierListId), builderName: String(builder.name)}
                }],
                createdEntryId: null,
                dryRun: true,
                saveState: before
              }
            };
          }
          let entry;
          try {
            entry = await adder.addTier();
            if (!entry || entry.entryId == null) throw new Error("created tier entry missing");
            if (name != null) await applyName(entry.entryId, entry, name);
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
          const entryId = String(entry.entryId);
          const after = f.changeStorage.getAutoSave();
          const afterRevision = await sha256(canonicalJson(after));
          const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
          const created = entries.find((candidate) => String(candidate.entryId) === entryId) || null;
          const afterPanels = Object.values(group.panels || {});
          const createdPanels = afterPanels.filter((candidate) => tierPanelEntryId(candidate) === entryId);
          const panel = createdPanels.length === 1 ? createdPanels[0] : null;
          const index = adder.getIndexOfEntry ? adder.getIndexOfEntry(created) : -1;
          const child = Array.isArray(adder.childElements) && index >= 0 ? adder.childElements[index] : null;
          const addChanges = tierChangesFor(after, entryId).filter((value) => value && value.operation === "add" && String(value.entryBuilderName) === String(builder.name));
          const unexpectedConditional = changedConditionalKeys(before, after)
            .filter((key) => !key.startsWith(entryId + "|"));
          const expectedAdd = (change) => change && change.changeType === "tier" &&
            change.changeValue && String(change.changeValue.entryId) === entryId &&
            change.changeValue.operation === "add" &&
            String(change.changeValue.entryBuilderName) === String(builder.name);
          const beforeNonConditional = JSON.stringify(nonConditionalChangeList(before));
          const afterNonConditional = JSON.stringify(nonConditionalChangeList(after).filter((change) => !expectedAdd(change)));
          const actualName = created ? rawDisplayNameOf(created) : "";
          const problems = placementProblems();
          const ok = !!created && !!panel && afterPanels.length === panels.length + 1 &&
            index >= 0 && child != null && addChanges.length === 1 &&
            (name == null || actualName === name) &&
            unexpectedConditional.length === 0 &&
            beforeNonConditional === afterNonConditional &&
            problems.length === 0;
          if (!ok) {
            return await fail("POSTCONDITION_FAILED", {
              op: op.op,
              entryId,
              created: !!created,
              panel: !!panel,
              panelCount: afterPanels.length,
              expectedPanelCount: panels.length + 1,
              adderIndex: index,
              child: child != null,
              addChanges,
              name: actualName,
              expectedName: name,
              unexpectedConditional,
              nonConditionalChanged: beforeNonConditional !== afterNonConditional,
              problems
            });
          }
          return {
            data: {
              beforeRevision,
              revision: afterRevision,
              changes: [{
                entryId,
                property: "addTier",
                from: null,
                to: {
                  name: actualName,
                  tierListId: String(tierListId),
                  builderName: String(builder.name)
                }
              }],
              createdEntryId: entryId,
              dryRun: false,
              saveState: after
            }
          };
        }

        if (op.op === "renameTier") {
          const panelResult = tierPanelForEntry(panels, op.entryId);
          if (panelResult.error) return panelResult;
          const panel = panelResult.panel;
          const entry = panel.filterEntry;
          if (!entry) return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "panel entry unavailable", entryId: String(op.entryId)}}};
          if (panel.settings && panel.settings.isTheDedicatedHiddenPanel) {
            return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "hidden tier entry", entryId: String(op.entryId)}}};
          }
          if (!isTierStructureEntry(entry)) {
            return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "not a tier entry", entryId: String(op.entryId)}}};
          }
          const name = validRuleName(op.name);
          if (name == null) return {error: {code: "NAME_INVALID", details: {name: op.name}}};
          const beforeName = rawDisplayNameOf(entry);
          if (options.dryRun) {
            return {
              data: {
                beforeRevision,
                revision: beforeRevision,
                changes: [{entryId: String(op.entryId), property: "renameTier", from: beforeName, to: name}],
                createdEntryId: null,
                dryRun: true,
                saveState: before
              }
            };
          }
          try {
            await applyName(op.entryId, entry, name);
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
          const actualName = rawDisplayNameOf(entry);
          const allowedKey = String(op.entryId) + "|CustomUserEntryDisplayName|1";
          const unexpectedConditional = changedConditionalKeys(before, after)
            .filter((key) => key !== allowedKey);
          const panelIds = (items) => items.map((panel) => String(panel.id)).sort().join("|");
          const unexpectedPanel = panelIds(Object.values(group.panels || {})) !== panelIds(panels);
          const problems = placementProblems();
          if (actualName !== name || unexpectedConditional.length > 0 ||
              nonConditionalChangeSignature(before) !== nonConditionalChangeSignature(after) ||
              unexpectedPanel || problems.length > 0) {
            return await fail("POSTCONDITION_FAILED", {
              op: op.op,
              entryId: String(op.entryId),
              expectedName: name,
              actualName,
              unexpectedConditional,
              unexpectedPanel,
              nonConditionalChanged: nonConditionalChangeSignature(before) !== nonConditionalChangeSignature(after),
              problems
            });
          }
          return {
            data: {
              beforeRevision,
              revision: await sha256(canonicalJson(after)),
              changes: [{entryId: String(op.entryId), property: "renameTier", from: beforeName, to: name}],
              createdEntryId: null,
              dryRun: false,
              saveState: after
            }
          };
        }

        if (op.op === "reorderTiers") {
          const builderResult = tierBuilderFor(f, tierListId, op.builderName);
          if (builderResult.error) return builderResult;
          const builder = builderResult.builder;
          const adder = builder.elementAdder;
          if (!adder || typeof adder.updateChanges_MetaElementOrder !== "function") {
            return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "tier adder cannot store order", builderName: String(builder.name)}}};
          }
          const entries = (Array.isArray(adder.currentEntries) ? adder.currentEntries : []).filter(Boolean);
          const currentOrder = entries.map((candidate) => String(candidate.entryId));
          if (currentOrder.length === 0) {
            return {error: {code: "TIER_REORDER_NOT_A_TIER_LIST", details: {tierListId: String(tierListId), builderName: String(builder.name)}}};
          }
          const wanted = Array.isArray(op.order) ? op.order.map((entryId) => String(entryId)) : null;
          if (wanted == null || wanted.length !== currentOrder.length ||
              new Set(wanted).size !== wanted.length ||
              wanted.some((entryId) => currentOrder.indexOf(entryId) < 0)) {
            return {
              error: {
                code: "TIER_REORDER_INVALID",
                details: {tierListId: String(tierListId), builderName: String(builder.name), current: currentOrder, order: wanted}
              }
            };
          }
          const beforeOrder = typeof adder.getEntryIdGuiOrder === "function"
            ? adder.getEntryIdGuiOrder().map((entry) => String(entry.entryId))
            : currentOrder;
          if (beforeOrder.join("|") === wanted.join("|")) {
            return {error: {code: "NO_CHANGES", details: {tierListId: String(tierListId), order: wanted}}};
          }
          if (options.dryRun) {
            return {
              data: {
                beforeRevision,
                revision: beforeRevision,
                changes: [{
                  entryId: "",
                  property: "reorderTiers",
                  from: beforeOrder,
                  to: wanted
                }],
                createdEntryId: null,
                dryRun: true,
                saveState: before
              }
            };
          }
          const entriesById = new Map(entries.map((candidate) => [String(candidate.entryId), candidate]));
          const childById = new Map();
          for (let index = 0; index < adder.currentEntries.length; index++) {
            const candidate = adder.currentEntries[index];
            if (candidate && Array.isArray(adder.childElements) && adder.childElements[index]) {
              childById.set(String(candidate.entryId), adder.childElements[index]);
            }
          }
          try {
            adder.currentEntries = wanted.map((entryId) => entriesById.get(entryId));
            if (Array.isArray(adder.childElements) && adder.childElements.length === wanted.length) {
              adder.childElements = wanted.map((entryId) => childById.get(entryId));
            } else if (typeof adder.checkForNewTiers === "function") {
              await adder.checkForNewTiers();
            }
            adder.updateChanges_MetaElementOrder();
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
          const actualOrder = typeof adder.getEntryIdGuiOrder === "function"
            ? adder.getEntryIdGuiOrder().map((entry) => String(entry.entryId))
            : [];
          const storedOrder = tierGuiOrder(after, builder.name);
          const changedConditional = changedConditionalKeys(before, after);
          const ok = actualOrder.join("|") === wanted.join("|") &&
            storedOrder.join("|") === wanted.join("|") &&
            changedConditional.length === 0 &&
            nonConditionalChangeSignature(before) === nonConditionalChangeSignature(after);
          if (!ok) {
            return await fail("POSTCONDITION_FAILED", {
              op: op.op,
              builderName: String(builder.name),
              expectedOrder: wanted,
              actualOrder,
              storedOrder,
              changedConditional
            });
          }
          return {
            data: {
              beforeRevision,
              revision: await sha256(canonicalJson(after)),
              changes: [{
                entryId: "",
                property: "reorderTiers",
                from: beforeOrder,
                to: wanted
              }],
              createdEntryId: null,
              dryRun: false,
              saveState: after
            }
          };
        }

        const panelResult = tierPanelForEntry(panels, op.entryId);
        if (panelResult.error) return panelResult;
        const panel = panelResult.panel;
        const entry = panel.filterEntry;
        if (!entry) return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "panel entry unavailable", entryId: String(op.entryId)}}};
        if (panel.settings && panel.settings.isTheDedicatedHiddenPanel) {
          return {error: {code: "TIER_HIDDEN_NOT_DELETABLE", details: {entryId: String(op.entryId)}}};
        }
        if (!isTierStructureEntry(entry)) {
          return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "not a tier entry", entryId: String(op.entryId)}}};
        }
        const fixedTier = (entry.tierTagType != null && String(entry.tierTagType) !== "") ||
          (entry.tierTagTier != null && String(entry.tierTagTier) !== "");
        if (fixedTier) {
          return {error: {code: "TIER_FIXED_NOT_STRUCTURAL", details: {reason: "fixed tier entry is not removable", entryId: String(op.entryId)}}};
        }
        const builder = entry.parentEntryBuilder || entry.entryBuilder || null;
        const adder = builder && builder.elementAdder ? builder.elementAdder : null;
        if (!builder || !adder || typeof adder.getIndexOfEntry !== "function" || typeof adder.removeTier !== "function") {
          return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "tier element adder unavailable", entryId: String(op.entryId)}}};
        }
        const index = adder.getIndexOfEntry(entry);
        if (index == null || index < 0) {
          return {error: {code: "TIER_STRUCTURE_UNSUPPORTED", details: {reason: "entry is not removable by its adder", entryId: String(op.entryId)}}};
        }
        const panelItems = Array.isArray(panel.value) ? panel.value.slice() : [];
        const entryItems = safeDynamic(entry, "BaseType");
        const items = Array.from(new Set([
          ...panelItems,
          ...(Array.isArray(entryItems) ? entryItems.map(String) : []),
        ]));
        const beforeName = rawDisplayNameOf(entry);
        let moveTarget = null;
        if (items.length > 0) {
          if (op.mode !== "move") {
            return {error: {code: "TIER_NOT_EMPTY", details: {entryId: String(op.entryId), items}}};
          }
          if (op.moveToEntryId != null) {
            const targetResult = tierPanelForEntry(panels, op.moveToEntryId);
            if (targetResult.error) return targetResult;
            moveTarget = targetResult.panel;
          } else if (op.moveToTier != null) {
            const matches = panels.filter((candidate) => tierPanelTier(candidate) === String(op.moveToTier));
            if (matches.length === 0) {
              return {error: {code: "TIER_MOVE_TARGET_INVALID", details: {entryId: String(op.entryId), moveToTier: String(op.moveToTier)}}};
            }
            if (matches.length > 1) {
              return {error: {code: "TIER_MOVE_TARGET_AMBIGUOUS", details: {entryId: String(op.entryId), moveToTier: String(op.moveToTier)}}};
            }
            moveTarget = matches[0];
          } else {
            moveTarget = panels.find((candidate) => String(candidate.id) === String(group.dedicatedHiddenPanelId)) || null;
            if (!moveTarget) {
              return {error: {code: "TIER_MOVE_TARGET_REQUIRED", details: {entryId: String(op.entryId), items}}};
            }
          }
          if (!moveTarget || String(moveTarget.id) === String(panel.id)) {
            return {error: {code: "TIER_MOVE_TARGET_INVALID", details: {entryId: String(op.entryId)}}};
          }
        }
        if (options.dryRun) {
          return {
            data: {
              beforeRevision,
              revision: beforeRevision,
              changes: [{
                entryId: String(op.entryId),
                property: "removeTier",
                from: {name: beforeName, tierListId: String(tierListId), items},
                to: moveTarget == null
                  ? null
                  : {
                      items,
                      targetEntryId: tierPanelEntryId(moveTarget),
                      targetTier: tierPanelTier(moveTarget)
                    }
              }],
              createdEntryId: null,
              dryRun: true,
              saveState: before
            }
          };
        }
        try {
          if (moveTarget) {
            for (const item of items) {
              const wasLocked = tierPanelLocked(panel, item);
              await group.deleteValue_AndFilter([item], true);
              await group.addValue_AndFilter([item], moveTarget.id, undefined, false);
              if (wasLocked) {
                moveTarget.filterEntry.getTierList().lockItem(item, true);
                await moveTarget.updateChanges();
              }
            }
          }
          await adder.removeTier(index);
          if (typeof TierChange !== "undefined" && typeof TierChange.removeConditionalChangesByEntryID === "function") {
            TierChange.removeConditionalChangesByEntryID(
              TierChange.createChangeValue(builder.name, "remove", String(op.entryId)),
            );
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
        const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
        const remaining = entries.find((candidate) => String(candidate.entryId) === String(op.entryId)) || null;
        const afterPanels = Object.values(group.panels || {});
        const remainingPanel = afterPanels.find((candidate) => tierPanelEntryId(candidate) === String(op.entryId)) || null;
        const residualTier = tierChangesFor(after, op.entryId);
        const residualConditional = Array.from(conditionalChangeMap(after).keys()).filter((key) => key.startsWith(String(op.entryId) + "|"));
        const cleanupProblems = [];
        if (builder.entryCollection && builder.entryCollection[String(op.entryId)]) cleanupProblems.push("builder.entryCollection");
        if (builder.accessCluster && builder.accessCluster.default && Array.isArray(builder.accessCluster.default.entryList) &&
            builder.accessCluster.default.entryList.some((candidate) => String(candidate.entryId) === String(op.entryId))) {
          cleanupProblems.push("builder.accessCluster");
        }
        if (Array.isArray(adder.currentEntries) && adder.currentEntries.some((candidate) => candidate && String(candidate.entryId) === String(op.entryId))) {
          cleanupProblems.push("adder.currentEntries");
        }
        if (Array.isArray(adder.childElements) && adder.childElements.some((child) => {
          if (!child) return false;
          if (child.entry && String(child.entry.entryId) === String(op.entryId)) return true;
          return Array.isArray(child.content) && child.content.some((candidate) => candidate && String(candidate.entryId) === String(op.entryId));
        })) {
          cleanupProblems.push("adder.childElements");
        }
        if (afterPanels.length !== panels.length - 1) cleanupProblems.push("panel count");
        const ignoredEntryIds = new Set([String(op.entryId)]);
        if (moveTarget) ignoredEntryIds.add(String(moveTarget.id));
        const changedConditional = changedConditionalKeys(before, after)
          .filter((key) => ![...ignoredEntryIds].some((entryId) => key.startsWith(entryId + "|")));
        const movedNames = new Set(items);
        const filteredChanges = (list) => list.filter((change) => {
          if (change.changeValue && ignoredEntryIds.has(String(change.changeValue.entryId))) return false;
          if (moveTarget && change.changeValue && change.changeValue.newValue) {
            const value = change.changeValue.newValue;
            const touched = [
              ...(Array.isArray(value.added) ? value.added : []),
              ...(Array.isArray(value.removed) ? value.removed : [])
            ].some((name) => movedNames.has(String(name)));
            if (touched) return false;
          }
          return true;
        });
        const beforeNonConditional = JSON.stringify(filteredChanges(nonConditionalChangeList(before)));
        const afterNonConditional = JSON.stringify(filteredChanges(nonConditionalChangeList(after)));
        const movedSet = new Set(items);
        const problems = placementProblems().filter((problem) => !movedSet.has(problem.baseType));
        if (moveTarget) {
          let afterPlacements;
          let afterLocks;
          try {
            afterPlacements = tierPanelPlacements(group);
            afterLocks = tierPanelLocks(group);
          } catch (error) {
            problems.push({reason: "move postcondition unavailable", message: String(error && error.message ? error.message : error)});
          }
          for (const item of items) {
            const placements = afterPlacements ? (afterPlacements.get(item) || new Set()) : new Set();
            if (placements.size !== 1 || !placements.has(String(moveTarget.id))) {
              problems.push({baseType: item, reason: "move target mismatch", expected: String(moveTarget.id), actual: [...placements]});
            }
            if (afterLocks && (beforeLocks.get(item) || false) !== (afterLocks.get(item) || false)) {
              problems.push({baseType: item, reason: "move changed lock", before: beforeLocks.get(item) || false, after: afterLocks.get(item) || false});
            }
          }
        }
        const changesOk = moveTarget ? true : beforeNonConditional === afterNonConditional;
        const ok = !remaining && !remainingPanel && residualTier.length === 0 && residualConditional.length === 0 &&
          cleanupProblems.length === 0 && changedConditional.length === 0 &&
          changesOk && problems.length === 0;
        if (!ok) {
          return await fail("POSTCONDITION_FAILED", {
            op: op.op,
            entryId: String(op.entryId),
            remaining: !!remaining,
            panel: !!remainingPanel,
            residualTier,
            residualConditional,
            cleanupProblems,
            changedConditional,
            nonConditionalChanged: beforeNonConditional !== afterNonConditional,
            problems
          });
        }
        return {
          data: {
            beforeRevision,
            revision: await sha256(canonicalJson(after)),
            changes: [{
              entryId: String(op.entryId),
              property: "removeTier",
              from: {name: beforeName, tierListId: String(tierListId), items},
              to: moveTarget == null
                ? null
                : {items, targetEntryId: tierPanelEntryId(moveTarget), targetTier: tierPanelTier(moveTarget)}
            }],
            createdEntryId: null,
            dryRun: false,
            saveState: after
          }
        };
      } finally {
        if (opId) window.__fbOperation = {busy: false, opId};
      }
    },

    async applyBtmLayerOp(btmName, op, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (!options || options.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        const name = String(btmName);
        if (["reset", "lockAll", "unlockAll"].indexOf(String(op)) < 0) {
          return {error: {code: "BTM_LAYER_OP_UNSUPPORTED", details: {op: String(op)}}};
        }
        const live = liveBtmMatrix(name);
        if (live.error) return live;
        const matrix = live.matrix;
        const accepted = Object.keys(matrix.initial_b2t || {});
        const beforeLayer = btmLayers(before).get(name) || null;
        try {
          if (op === "reset") {
            await matrix.reset();
          } else {
            matrix.toggleAllLocks(op === "lockAll");
            if (typeof matrix.updateChanges === "function") matrix.updateChanges();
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
        const afterLayer = btmLayers(after).get(name) || null;
        const changes = btmLayerDiff(beforeLayer, afterLayer);
        const changedKeys = changedSaveKeys(before, after);
        const allowedPrefix = "dynamic|" + name + "|";
        const unexpectedKeys = changedKeys.filter((key) => !key.startsWith(allowedPrefix));
        const problems = [];
        if (op === "reset") {
          if (afterLayer && afterLayer.changes.length > 0) {
            problems.push({reason: "layer is not empty after reset", changeCount: afterLayer.changes.length});
          }
        } else if (op === "lockAll") {
          const layerChanges = afterLayer ? afterLayer.changes : [];
          if (layerChanges.length !== accepted.length) {
            problems.push({reason: "not every accepted base is locked", expected: accepted.length, actual: layerChanges.length});
          }
          if (layerChanges.some((change) => !change.locked)) {
            problems.push({reason: "unlocked base after lockAll"});
          }
        } else if (afterLayer && afterLayer.changes.some((change) => change.locked)) {
          problems.push({reason: "locked base after unlockAll"});
        }
        if (unexpectedKeys.length > 0 || problems.length > 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              details: {
                rolledBack: restored.ok,
                restoreError: restored.message,
                unexpectedKeys,
                problems
              }
            }
          };
        }
        if (changes.length === 0 && op !== "reset") {
          return {error: {code: "BTM_LAYER_NOOP", details: {btmName: name, op}}};
        }
        const afterRevision = await sha256(canonicalJson(after));
        const change = {
          op: String(op),
          btmName: name,
          changeCount: afterLayer ? afterLayer.changes.length : 0,
          lockedCount: afterLayer ? afterLayer.changes.filter((entry) => entry.locked).length : 0
        };
        if (options.dryRun) {
          const restored = await restoreState(before);
          if (!restored.ok) {
            return {error: {code: "ROLLBACK_FAILED", message: restored.message}};
          }
          return {
            data: {
              beforeRevision,
              revision: await sha256(canonicalJson(f.changeStorage.getAutoSave())),
              change,
              dryRun: true,
              saveState: f.changeStorage.getAutoSave()
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: afterRevision,
            change,
            dryRun: false,
            saveState: after
          }
        };
      } finally {
        if (opId) window.__fbOperation = {busy: false, opId};
      }
    },

    async applyTierListEdits(tierListId, ops, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (!options || options.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        if (!Array.isArray(ops) || ops.length === 0) return {error: {code: "OPS_REQUIRED"}};
        if (typeof CustomSet === "undefined" || typeof CustomSet.getGlobalSetGroupManager !== "function") {
          return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "CustomSet unavailable"}}};
        }
        const manager = CustomSet.getGlobalSetGroupManager();
        const id = String(tierListId);
        const group = manager && manager.groups ? manager.groups[id] : null;
        const panels = group && group.panels ? Object.values(group.panels) : [];
        if (!group || panels.length === 0) {
          return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {tierListId: id}}};
        }
        for (const panel of panels) {
          const list = panel && panel.filterEntry && typeof panel.filterEntry.getTierList === "function"
            ? panel.filterEntry.getTierList()
            : null;
          if (!list || typeof list.isItemLocked !== "function") {
            return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "lock state unavailable"}}};
          }
        }
        const itemData = f.itemsData && f.itemsData.itemsBasetypeDictionary
          ? f.itemsData.itemsBasetypeDictionary
          : null;
        if (!itemData) {
          return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "item data unavailable"}}};
        }
        const hiddenPanelId = group.dedicatedHiddenPanelId;
        const hiddenPanel = hiddenPanelId == null
          ? null
          : panels.find((panel) => String(panel.id) === String(hiddenPanelId)) || null;
        if (hiddenPanelId != null && !hiddenPanel) {
          return {error: {code: "TIER_LIST_NOT_EDITABLE", details: {reason: "hidden panel missing"}}};
        }
        const resolveTarget = (op) => {
          if (op.targetEntryId != null) {
            const wanted = String(op.targetEntryId);
            const matches = panels.filter((panel) => tierPanelEntryId(panel) === wanted);
            if (matches.length === 0) return {error: {code: "TIER_TARGET_NOT_FOUND", details: {targetEntryId: wanted}}};
            if (matches.length > 1) {
              return {error: {code: "TIER_TARGET_AMBIGUOUS", details: {targetEntryId: wanted, count: matches.length}}};
            }
            return {panel: matches[0]};
          }
          if (op.targetTier == null) return {error: {code: "TIER_TARGET_REQUIRED"}};
          const tier = String(op.targetTier);
          const matches = panels.filter((panel) => tierPanelTier(panel) === tier);
          if (matches.length === 0) {
            return {
              error: {
                code: "TIER_NOT_FOUND",
                details: {tier, entries: panels.map((panel) => ({entryId: tierPanelEntryId(panel), tier: tierPanelTier(panel)}))}
              }
            };
          }
          if (matches.length > 1) {
            return {
              error: {
                code: "TIER_TARGET_AMBIGUOUS",
                details: {tier, entryIds: matches.map((panel) => tierPanelEntryId(panel))}
              }
            };
          }
          return {panel: matches[0]};
        };

        const requested = new Set();
        const planned = [];
        for (const op of ops) {
          if (!op || typeof op !== "object") return {error: {code: "OPS_INVALID"}};
          if (!Array.isArray(op.items) || op.items.length === 0) {
            return {error: {code: "OPS_INVALID", details: {op: op.op}}};
          }
          if (op.op !== "move" && op.op !== "add" && op.op !== "remove" && op.op !== "lock") {
            return {error: {code: "OPS_INVALID", details: {op: op.op}}};
          }
          let target = null;
          if (op.op === "move" || op.op === "add") {
            const resolved = resolveTarget(op);
            if (resolved.error) return resolved;
            target = resolved.panel;
          }
          for (const rawItem of op.items) {
            const item = String(rawItem == null ? "" : rawItem);
            if (item === "") return {error: {code: "BASE_TYPE_NOT_FOUND", details: {baseType: item}}};
            if (requested.has(item)) return {error: {code: "DUPLICATE_TARGET", details: {baseType: item}}};
            requested.add(item);
            if (!Object.prototype.hasOwnProperty.call(itemData, item)) {
              return {error: {code: "BASE_TYPE_NOT_FOUND", details: {baseType: item}}};
            }
            const current = panels.filter((panel) => Array.isArray(panel.value) && panel.value.includes(item));
            if (current.length > 1) {
              return {
                error: {
                  code: "TIER_LIST_ITEM_AMBIGUOUS",
                  details: {baseType: item, entryIds: current.map((panel) => tierPanelEntryId(panel))}
                }
              };
            }
            if ((op.op === "move" || op.op === "remove" || op.op === "lock") && current.length === 0) {
              return {error: {code: "BASE_TYPE_NOT_IN_TIER_LIST", details: {baseType: item, tierListId: id}}};
            }
            if (op.op === "add" && current.length > 0) {
              return {
                error: {
                  code: "BASE_TYPE_ALREADY_IN_TIER_LIST",
                  details: {baseType: item, tierListId: id, entryId: tierPanelEntryId(current[0])}
                }
              };
            }
            if (op.op === "remove" && hiddenPanel && current.length === 1 && String(current[0].id) === String(hiddenPanel.id)) {
              return {error: {code: "BASE_TYPE_ALREADY_HIDDEN", details: {baseType: item, tierListId: id}}};
            }
            planned.push({op, item, current: current[0] || null, target});
          }
        }

        let beforePlacements;
        let beforeLocks;
        try {
          beforePlacements = tierPanelPlacements(group);
          beforeLocks = tierPanelLocks(group);
        } catch (error) {
          return {
            error: {
              code: "TIER_LIST_NOT_EDITABLE",
              details: {reason: "lock state unavailable", message: String(error && error.message ? error.message : error)}
            }
          };
        }
        const setLock = async (panel, item, locked) => {
          panel.filterEntry.getTierList().lockItem(item, locked);
          await panel.updateChanges();
        };
        const moveItem = async (item, source, target) => {
          const wasLocked = source ? tierPanelLocked(source, item) : false;
          if (source) await group.deleteValue_AndFilter([item], true);
          await group.addValue_AndFilter([item], target.id, undefined, false);
          if (wasLocked) await setLock(target, item, true);
        };
        try {
          for (const plan of planned) {
            const {op, item, target} = plan;
            if (op.op === "move" || op.op === "add") {
              const current = plan.current;
              if (current && String(current.id) === String(target.id)) continue;
              if (current) await moveItem(item, current, target);
              else await group.addValue_AndFilter([item], target.id, undefined, false);
            } else if (op.op === "remove") {
              const current = plan.current;
              if (hiddenPanel && String(current.id) !== String(hiddenPanel.id)) {
                await moveItem(item, current, hiddenPanel);
              } else {
                await group.deleteValue_AndFilter([item], false);
              }
            } else if (op.op === "lock") {
              await setLock(plan.current, item, op.locked === true);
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
        let afterPlacements;
        let afterLocks;
        try {
          afterPlacements = tierPanelPlacements(group);
          afterLocks = tierPanelLocks(group);
        } catch (error) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              details: {
                reason: "postcondition unavailable",
                rolledBack: restored.ok,
                restoreError: restored.message,
                message: String(error && error.message ? error.message : error)
              }
            }
          };
        }
        const problems = [];
        for (const plan of planned) {
          const {op, item} = plan;
          const actualPanels = afterPlacements.get(item) || new Set();
          const expectedPanelId = op.op === "move" || op.op === "add"
            ? String(plan.target.id)
            : op.op === "remove"
              ? (hiddenPanel && String(plan.current.id) !== String(hiddenPanel.id) ? String(hiddenPanel.id) : null)
              : String(plan.current.id);
          if (expectedPanelId == null) {
            if (actualPanels.size > 0) problems.push({baseType: item, reason: "still assigned", actual: [...actualPanels]});
          } else if (actualPanels.size !== 1 || !actualPanels.has(expectedPanelId)) {
            problems.push({baseType: item, reason: "wrong panel", actual: [...actualPanels], expected: expectedPanelId});
          }
          const expectedLock = op.op === "lock"
            ? op.locked === true
            : op.op === "remove" && expectedPanelId == null
              ? false
              : (beforeLocks.get(item) || false);
          const actualLock = afterLocks.get(item) || false;
          if (actualLock !== expectedLock) {
            problems.push({baseType: item, reason: "wrong lock", actual: actualLock, expected: expectedLock});
          }
        }
        const allBases = new Set([...beforePlacements.keys(), ...afterPlacements.keys()]);
        for (const baseType of allBases) {
          if (requested.has(baseType)) continue;
          const beforeSet = beforePlacements.get(baseType) || new Set();
          const afterSet = afterPlacements.get(baseType) || new Set();
          if ([...beforeSet].sort().join("|") !== [...afterSet].sort().join("|")) {
            problems.push({baseType, reason: "unexpected placement change"});
          }
          if ((beforeLocks.get(baseType) || false) !== (afterLocks.get(baseType) || false)) {
            problems.push({baseType, reason: "unexpected lock change"});
          }
        }
        const allowedKeys = tierAllowedKeys(group);
        const changedKeys = changedSaveKeys(before, after);
        const unexpectedKeys = changedKeys.filter((key) => !allowedKeys.has(key));
        if (problems.length > 0 || unexpectedKeys.length > 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              details: {rolledBack: restored.ok, restoreError: restored.message, problems, unexpectedKeys}
            }
          };
        }

        const panelById = new Map(panels.map((panel) => [String(panel.id), panel]));
        const effective = [];
        for (const item of requested) {
          const fromSet = beforePlacements.get(item) || new Set();
          const toSet = afterPlacements.get(item) || new Set();
          const fromPanel = fromSet.size === 1 ? panelById.get([...fromSet][0]) || null : null;
          const toPanel = toSet.size === 1 ? panelById.get([...toSet][0]) || null : null;
          const from = fromPanel
            ? tierPanelInfo(fromPanel, beforeLocks.get(item) || false)
            : null;
          const to = toPanel
            ? tierPanelInfo(toPanel, afterLocks.get(item) || false)
            : null;
          if (JSON.stringify(from) !== JSON.stringify(to)) {
            effective.push({baseType: item, from, to});
          }
        }
        if (effective.length === 0) {
          const beforeContent = contentFingerprint(before);
          const afterContent = contentFingerprint(after);
          const contentChanged = beforeContent == null || afterContent == null || beforeContent !== afterContent;
          if (contentChanged) {
            const restored = await restoreState(before);
            if (!restored.ok) {
              return {
                error: {
                  code: "ROLLBACK_FAILED",
                  details: {reason: "no effective changes", restoreError: restored.message}
                }
              };
            }
            return {
              error: {
                code: "POSTCONDITION_FAILED",
                details: {
                  reason: "content changed without effective changes",
                  rolledBack: true,
                  changedKeys
                }
              }
            };
          }
          return {error: {code: "NO_CHANGES"}};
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
              changes: effective,
              dryRun: true,
              saveState: restoredSave
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: afterRevision,
            changes: effective,
            dryRun: false,
            saveState: after
          }
        };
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
      const loaded = loadedState(f);
      const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
      const waypoints = f.filterData && f.filterData.waypoints
        ? (Array.isArray(f.filterData.waypoints.list)
            ? f.filterData.waypoints.list
            : Object.values(f.filterData.waypoints.lookUp || {}))
        : [];
      return {
        loggedIn: typeof PoeOAuthUtils !== "undefined" && PoeOAuthUtils.isLoggedIn(),
        userName: typeof PoeOAuthUtils !== "undefined" ? (PoeOAuthUtils.userName ?? null) : null,
        filterName: current.filterBranch.name,
        strictness: current.strictness.name,
        style: current.style.name,
        changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
        saveLoaded: loaded.saveLoaded,
        customizerLoaded: loaded.customizerLoaded,
        customRuleCount: loaded.saveLoaded ? entries.filter(isCustomRule).length : 0,
        sectionCount: loaded.saveLoaded ? waypoints.length : 0,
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

    async listCustomRules(query) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      if (!f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "CUSTOMIZER_NOT_LOADED", details: loadedState(f)}};
      }
      const entries = f.filterData.filterEntries;
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const targets = targetMap(save);
      const sections = sectionMap(entries, targets);
      const deltas = deltaKeys(save);
      const needle = query == null ? null : String(query).toLowerCase();
      const rules = entries
        .map((entry, order) => isCustomRule(entry) ? customRuleSummary(entry, order, deltas, sections, targets) : null)
        .filter((rule) => rule != null)
        .filter((rule) => needle == null ||
          rule.name.toLowerCase().includes(needle) ||
          rule.entryId.toLowerCase().includes(needle));
      return {revision, rules};
    },

    async getCustomRule(entryId) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      if (!f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "CUSTOMIZER_NOT_LOADED", details: loadedState(f)}};
      }
      const entries = f.filterData.filterEntries;
      const order = entries.findIndex((entry) => String(entry && entry.entryId != null ? entry.entryId : "") === String(entryId));
      if (order < 0) return {error: {code: "CUSTOM_RULE_NOT_FOUND", details: {entryId}}};
      const entry = entries[order];
      if (!isCustomRule(entry)) {
        return {
          error: {
            code: "CUSTOM_RULE_NOT_EDITABLE",
            details: {entryId, kind: entryKind(entry), frozen: isFrozen(entry)}
          }
        };
      }
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const targets = targetMap(save);
      const sections = sectionMap(entries, targets);
      const summary = customRuleSummary(entry, order, deltaKeys(save), sections, targets);
      const all = entryConditions(entry);
      let raw = "";
      try {
        raw = typeof entry.compileFullText === "function" ? entry.compileFullText(false, "filter") : "";
      } catch (error) {
        raw = "";
      }
      return {
        revision,
        ...summary,
        conditions: all.filter((condition) => condition.kind === "condition"),
        actions: all.filter((condition) => condition.kind === "action"),
        raw
      };
    },

    async listSections() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      if (!f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "CUSTOMIZER_NOT_LOADED", details: loadedState(f)}};
      }
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const waypoints = f.filterData.waypoints;
      const list = waypoints
        ? (Array.isArray(waypoints.list) ? waypoints.list : Object.values(waypoints.lookUp || {}))
        : [];
      const waypointByEntry = new Map();
      const sections = list.map((waypoint) => {
        const entryId = waypointEntryId(waypoint);
        if (entryId) waypointByEntry.set(entryId, waypoint);
        const entry = waypoint && waypoint.entry && typeof waypoint.entry === "object"
          ? waypoint.entry
          : (entryId
              ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === entryId)
              : null);
        return {
          id: String(waypoint.id),
          name: String(waypoint.name ?? ""),
          shortName: String(waypoint.shortName ?? ""),
          internalOrder: waypoint.internalOrder == null ? null : Number(waypoint.internalOrder),
          entryId,
          tags: sectionTagsOf(entry),
          capabilities: ["read"]
        };
      });
      const orphans = f.filterData.filterEntries
        .filter((entry) => {
          const tags = sectionTagsOf(entry);
          return tags != null && !waypointByEntry.has(String(entry.entryId));
        })
        .map((entry) => {
          const tags = sectionTagsOf(entry);
          return {
            id: String(entry.entryId),
            name: displayNameOf(entry) || (tags && tags[0] ? tags[0] : ""),
            shortName: "",
            internalOrder: null,
            entryId: String(entry.entryId),
            tags,
            capabilities: ["read"]
          };
        });
      return {revision, sections, orphans};
    },

    async listThemes() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const current = f.fileSelectionHandler.getCurrentFilterObject();
      const branch = current && current.filterBranch ? current.filterBranch : null;
      if (!branch) return {error: {code: "FILTER_BRANCH_UNAVAILABLE"}};
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const styles = Array.isArray(branch.styleOptions) ? branch.styleOptions : [];
      const currentTheme = String(f.fileSelectionHandler.currentStyle || "");
      return {
        revision,
        baseFilter: String(f.fileSelectionHandler.currentFilter || ""),
        baseFilterDisplayName: String(branch.displayName || ""),
        currentTheme,
        themes: styles.map((style) => ({
          name: String(style && style.name != null ? style.name : ""),
          description: String(style && style.description != null ? style.description : ""),
          current: String(style && style.name != null ? style.name : "") === currentTheme
        })).filter((style) => style.name !== ""),
        themeEditCount: themeEditChanges(f).length
      };
    },

    async applyTheme(theme, options) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const selection = selectionOf(f);
      const current = f.fileSelectionHandler.getCurrentFilterObject();
      const branch = current && current.filterBranch ? current.filterBranch : null;
      if (!branch) return {error: {code: "FILTER_BRANCH_UNAVAILABLE"}};
      const styles = Array.isArray(branch.styleOptions) ? branch.styleOptions : [];
      const target = styles.find((style) => String(style && style.name) === String(theme));
      if (!target) {
        return {
          error: {
            code: "THEME_NOT_FOUND",
            details: {theme: String(theme), available: styles.map((style) => String(style && style.name))}
          }
        };
      }
      const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      const beforeRevision = await sha256(canonicalJson(before));
      if (!options || options.expectedRevision !== beforeRevision) {
        return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
      }
      if (selection.theme === String(theme)) {
        return {error: {code: "NO_CHANGES", details: {theme: String(theme)}}};
      }
      const edits = themeEditChanges(f);
      if (edits.length > 0) {
        return {
          error: {
            code: "THEME_EDITS_PRESENT",
            details: {
              count: edits.length,
              message: "Changing the filter theme would discard Theme-editor changes. Revert those changes first."
            }
          }
        };
      }
      if (f.fileSelectionHandler.isSwappingBaseFilter) {
        return {error: {code: "FILTER_SWAP_IN_PROGRESS"}};
      }
      const previousTheme = selection.theme;
      let confirmCalled = false;
      const originalConfirm = window.confirm;
      window.confirm = () => {
        confirmCalled = true;
        return false;
      };
      try {
        await f.fileSelectionHandler.selectFilter("style", String(theme));
      } catch (error) {
        window.confirm = originalConfirm;
        const restored = await restoreThemeAndState(f, previousTheme, before);
        return {
          error: {
            code: restored.ok ? "THEME_APPLY_FAILED" : "ROLLBACK_FAILED",
            message: String(error && error.message ? error.message : error),
            details: {rolledBack: restored.ok, restoreError: restored.message}
          }
        };
      } finally {
        window.confirm = originalConfirm;
      }
      if (confirmCalled) {
        return {
          error: {
            code: "THEME_EDITS_PRESENT",
            details: {message: "FilterBlade requested confirmation because Theme-editor changes exist."}
          }
        };
      }
      const after = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      let savedStyle = null;
      try {
        const content = typeof after.saveStateContent === "string" ? JSON.parse(after.saveStateContent) : null;
        savedStyle = content ? content.style : null;
      } catch (error) {
        savedStyle = null;
      }
      if (selectionOf(f).theme !== String(theme) || savedStyle !== String(theme)) {
        const restored = await restoreThemeAndState(f, previousTheme, before);
        return {
          error: {
            code: restored.ok ? "THEME_POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
            details: {
              expected: String(theme),
              actualTheme: selectionOf(f).theme,
              actualSavedStyle: savedStyle,
              rolledBack: restored.ok,
              restoreError: restored.message
            }
          }
        };
      }
      const revision = await sha256(canonicalJson(after));
      const changes = [{ruleId: "theme", property: "style", from: previousTheme, to: String(theme)}];
      if (options.dryRun) {
        const restored = await restoreThemeAndState(f, previousTheme, before);
        if (!restored.ok) {
          return {error: {code: "ROLLBACK_FAILED", message: restored.message, details: {theme: String(theme)}}};
        }
        const restoredSave = f.changeStorage.getAutoSave();
        const restoredRevision = await sha256(canonicalJson(restoredSave));
        return {
          data: {
            beforeRevision,
            revision: restoredRevision,
            previousTheme,
            theme: String(theme),
            changes,
            dryRun: true,
            saveState: restoredSave
          }
        };
      }
      return {
        data: {
          beforeRevision,
          revision,
          previousTheme,
          theme: String(theme),
          changes,
          dryRun: false,
          saveState: after
        }
      };
    },

    async listFilterBases() {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const selection = selectionOf(f);
      const branches = Array.isArray(f.fileSelectionHandler.filterBranches) ? f.fileSelectionHandler.filterBranches : [];
      return {
        revision,
        baseFilter: selection.baseFilter,
        strictness: selection.strictness,
        theme: selection.theme,
        bases: branches.map((branch) => ({
          name: String(branch && branch.name != null ? branch.name : ""),
          displayName: String(branch && branch.displayName != null ? branch.displayName : ""),
          type: String(branch && branch.type != null ? branch.type : "filter"),
          current: String(branch && branch.name) === selection.baseFilter,
          strictnessLevels: (Array.isArray(branch && branch.strictnessLevels) ? branch.strictnessLevels : [])
            .map((level) => String(level && level.name != null ? level.name : ""))
            .filter((name) => name !== ""),
          themes: (Array.isArray(branch && branch.styleOptions) ? branch.styleOptions : [])
            .map((style) => String(style && style.name != null ? style.name : ""))
            .filter((name) => name !== "")
        })).filter((branch) => branch.name !== "")
      };
    },

    async createFilter(input, options) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      const beforeRevision = await sha256(canonicalJson(before));
      if (!options || options.expectedRevision !== beforeRevision) {
        return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
      }
      const branches = Array.isArray(f.fileSelectionHandler.filterBranches) ? f.fileSelectionHandler.filterBranches : [];
      const branch = branches.find((candidate) => String(candidate && candidate.name) === String(input.baseFilter));
      if (!branch) {
        return {
          error: {
            code: "BASE_FILTER_NOT_FOUND",
            details: {baseFilter: String(input.baseFilter), available: branches.map((candidate) => String(candidate && candidate.name))}
          }
        };
      }
      const levels = (Array.isArray(branch.strictnessLevels) ? branch.strictnessLevels : [])
        .map((level) => String(level && level.name != null ? level.name : ""))
        .filter((name) => name !== "");
      const strictness = input.strictness != null ? String(input.strictness) : levels[0];
      if (!strictness || levels.indexOf(strictness) < 0) {
        return {error: {code: "STRICTNESS_NOT_FOUND", details: {strictness: String(input.strictness), available: levels}}};
      }
      const themes = (Array.isArray(branch.styleOptions) ? branch.styleOptions : [])
        .map((style) => String(style && style.name != null ? style.name : ""))
        .filter((name) => name !== "");
      const theme = input.theme != null ? String(input.theme) : themes[0];
      if (!theme || themes.indexOf(theme) < 0) {
        return {error: {code: "THEME_NOT_FOUND", details: {theme: String(input.theme), available: themes}}};
      }
      const previous = selectionOf(f);
      if (!options.dryRun && options.confirm !== "CREATE") {
        return {error: {code: "CONFIRM_REQUIRED", details: {expected: "CREATE"}}};
      }
      if (options.dryRun) {
        return {
          data: {
            beforeRevision,
            revision: beforeRevision,
            dryRun: true,
            baseFilter: String(branch.name),
            baseFilterDisplayName: String(branch.displayName || ""),
            strictness,
            theme,
            changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
            previous: {...previous, revision: beforeRevision},
            saveState: before
          }
        };
      }
      if (f.fileSelectionHandler.isSwappingBaseFilter) {
        return {error: {code: "FILTER_SWAP_IN_PROGRESS"}};
      }
      try {
        if (f.fileSelectionHandler.currentFilter !== String(branch.name)) {
          await f.fileSelectionHandler.selectFilter("filter", String(branch.name));
        }
        if (selectionOf(f).strictness !== strictness) {
          await f.fileSelectionHandler.selectFilter("strictness", strictness);
        }
        if (f.fileSelectionHandler.currentStyle !== theme) {
          await f.fileSelectionHandler.selectFilter("style", theme);
        }
        if (!(await waitForFilterLoad(f))) throw new Error("FILTER_LOAD_TIMEOUT");
        f.changeStorage.clearStorage(true);
        if (typeof f.changeStorage.addUnsavedChange === "function") {
          f.changeStorage.addUnsavedChange();
        }
        if (!(await waitForFilterLoad(f))) throw new Error("FILTER_LOAD_TIMEOUT");
        if (typeof f.changeStorage.setCurrentlyActiveSaveState === "function") {
          f.changeStorage.setCurrentlyActiveSaveState(f.changeStorage.getAutoSave());
        }
        await ensureCustomizeTree(f);
      } catch (error) {
        const restored = await restoreSelectionAndState(f, previous, before);
        return {
          error: {
            code: restored.ok ? "FILTER_CREATE_FAILED" : "ROLLBACK_FAILED",
            message: String(error && error.message ? error.message : error),
            details: {rolledBack: restored.ok, restoreError: restored.message}
          }
        };
      }
      const after = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      const selected = selectionOf(f);
      let savedStyle = null;
      let savedStrictness = null;
      try {
        const content = typeof after.saveStateContent === "string" ? JSON.parse(after.saveStateContent) : null;
        savedStyle = content ? content.style : null;
        savedStrictness = content && content.strictness ? content.strictness.name : null;
      } catch (error) {
        savedStyle = null;
        savedStrictness = null;
      }
      if (selected.baseFilter !== String(branch.name) || selected.strictness !== strictness ||
          selected.theme !== theme || savedStyle !== theme || savedStrictness !== strictness) {
        const restored = await restoreSelectionAndState(f, previous, before);
        return {
          error: {
            code: restored.ok ? "FILTER_CREATE_POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
            details: {
              expected: {baseFilter: String(branch.name), strictness, theme},
              actual: {...selected, savedStyle, savedStrictness},
              rolledBack: restored.ok,
              restoreError: restored.message
            }
          }
        };
      }
      return {
        data: {
          beforeRevision,
          revision: await sha256(canonicalJson(after)),
          dryRun: false,
          baseFilter: String(branch.name),
          baseFilterDisplayName: String(branch.displayName || ""),
          strictness,
          theme,
          changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
          previous: {...previous, revision: beforeRevision},
          saveState: after
        }
      };
    },

    async appearanceOptions() {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      if (typeof VisualEditor === "undefined") {
        return {error: {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {missing: ["VisualEditor"]}}};
      }
      const save = f.changeStorage.getAutoSave();
      const styles = f.filterData && f.filterData.filterEntryStyles ? f.filterData.filterEntryStyles : null;
      const details = styles && styles.styleToDetails ? styles.styleToDetails : {};
      const styleCombos = Object.keys(details)
        .filter((id) => !details[id] || details[id].isValid !== false)
        .map((id) => {
          const detail = details[id] || {};
          return {
            id: String(id),
            category: detail.entryCategory == null ? null : String(detail.entryCategory),
            name: detail.entryName == null ? null : String(detail.entryName),
            description: detail.styleDescription == null || detail.styleDescription === ""
              ? null
              : String(detail.styleDescription)
          };
        })
        .sort((left, right) =>
          String(left.category ?? "").localeCompare(String(right.category ?? "")) ||
          String(left.name ?? "").localeCompare(String(right.name ?? "")) ||
          left.id.localeCompare(right.id),
        );
      const soundTypes = appearanceList("soundTypes") ?? [];
      const soundTypeNames = appearanceList("soundTypeNames") ?? [];
      const soundIds = appearanceList("soundID") ?? [];
      const soundNames = appearanceList("soundList") ?? [];
      const communitySounds = appearanceStringSet("communitySounds");
      const effectColors = appearanceStringSet("beamColors");
      const sizes = appearanceList("mapIconSizes");
      const mapIconColors = appearanceStringSet("mapIconColors");
      const mapIconShapes = appearanceStringSet("mapIconShapes");
      const missing = [];
      if (soundTypes.length === 0) missing.push("soundTypes");
      if (soundIds.length === 0) missing.push("soundID");
      if (!communitySounds || communitySounds.size === 0) missing.push("communitySounds");
      if (!effectColors || effectColors.size === 0) missing.push("beamColors");
      if (!sizes || sizes.length === 0) missing.push("mapIconSizes");
      if (!mapIconColors || mapIconColors.size === 0) missing.push("mapIconColors");
      if (!mapIconShapes || mapIconShapes.size === 0) missing.push("mapIconShapes");
      if (missing.length > 0) {
        return {error: {code: "APPEARANCE_OPTIONS_UNAVAILABLE", details: {missing}}};
      }
      return {
        revision: await sha256(canonicalJson(save)),
        soundTypes: soundTypes.map((ident, index) => ({
          ident: String(ident),
          name: String(soundTypeNames[index] ?? ident)
        })),
        sounds: soundIds.map((id, index) => ({
          id: String(id),
          name: String(soundNames[index] ?? id)
        })),
        communitySounds: Array.from(communitySounds).map(String),
        effectColors: Array.from(effectColors).map(String),
        minimap: {
          sizes: sizes.map((entry) => ({
            value: Number(entry[0]),
            label: String(entry[1] ?? entry[0])
          })),
          colors: Array.from(mapIconColors).map(String),
          shapes: Array.from(mapIconShapes).map(String)
        },
        styleCombos
      };
    },

    async listTierLists() {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !f.filterData.tierListData || !f.filterData.tierListData.tierLists) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const save = f.changeStorage.getAutoSave();
      const lists = f.filterData.tierListData.tierLists;
      const ids = Object.keys(lists);
      for (const id of ids) {
        if (!lists[id] || typeof lists[id] !== "object" || !Array.isArray(lists[id].filterEntries)) {
          return {error: {code: "TIER_DATA_UNAVAILABLE", details: {tierListId: id}}};
        }
      }
      const builders = buildersByTierList();
      const tierLists = ids
        .map((id) => tierListInfo(lists[id], id, builders))
        .sort((left, right) =>
          Number(left.tierListId) - Number(right.tierListId) ||
          left.tierListId.localeCompare(right.tierListId),
        );
      return {revision: await sha256(canonicalJson(save)), tierLists};
    },

    async getTierList(tierListId) {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !f.filterData.tierListData || !f.filterData.tierListData.tierLists) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const id = String(tierListId);
      const lists = f.filterData.tierListData.tierLists;
      if (!Object.prototype.hasOwnProperty.call(lists, id)) {
        return {error: {code: "TIER_LIST_NOT_FOUND", details: {tierListId: id}}};
      }
      const list = lists[id];
      if (!list || typeof list !== "object" || !Array.isArray(list.filterEntries)) {
        return {error: {code: "TIER_DATA_UNAVAILABLE", details: {tierListId: id}}};
      }
      const save = f.changeStorage.getAutoSave();
      const info = tierListInfo(list, id, buildersByTierList());
      const lockedItems = lockedItemsOf(list);
      const lockedSet = new Set(lockedItems);
      const entries = (Array.isArray(list.filterEntries) ? list.filterEntries : []).map((entry, index) => {
        const baseTypes = stringArray(safeDynamic(entry, "BaseType"));
        const showHide = safeDynamic(entry, "ShowHide");
        return {
          index,
          entryId: String(entry && entry.entryId != null ? entry.entryId : ""),
          name: displayNameOf(entry),
          tier: entry && entry.tierTagTier != null ? String(entry.tierTagTier) : "",
          type: entry && entry.tierTagType != null ? String(entry.tierTagType) : "",
          group: entry && entry.strictnessGroup != null ? String(entry.strictnessGroup) : null,
          active: !!(entry && typeof entry.isActive_ForUser === "function"
            ? entry.isActive_ForUser()
            : entry && entry.active),
          showHide: showHide == null ? null : String(showHide),
          styleCombo: styleComboOf(entry),
          baseTypes,
          lockedBaseTypes: baseTypes.filter((baseType) => lockedSet.has(baseType))
        };
      });
      return {
        revision: await sha256(canonicalJson(save)),
        ...info,
        lockedItems,
        entries
      };
    },

    async listBtm() {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const save = f.changeStorage.getAutoSave();
      const parsedDefinitions = btmDefinitions();
      if (parsedDefinitions.errors.length > 0) {
        return {error: {code: "BTM_DEFINITIONS_UNAVAILABLE", details: {errors: parsedDefinitions.errors}}};
      }
      const definitions = parsedDefinitions.definitions;
      const layers = btmLayers(save);
      if (definitions.length === 0 && layers.size === 0) {
        return {error: {code: "BTM_DEFINITIONS_UNAVAILABLE"}};
      }
      const byName = new Map(definitions.map((definition) => [definition.btmName, definition]));
      for (const name of layers.keys()) {
        if (!byName.has(name)) {
          byName.set(name, {btmName: name, version: "", ruleSetName: "", catchall: null, tiers: [], tierCount: null});
        }
      }
      const btms = [...byName.values()].map((definition) => {
        const layer = layers.get(definition.btmName);
        const changes = layer ? layer.changes : [];
        return {
          btmName: definition.btmName,
          version: btmVersion(definition, layer),
          tierCount: definition.tierCount == null ? null : definition.tierCount,
          catchall: definition.catchall == null ? null : definition.catchall,
          changeCount: changes.length,
          lockedCount: changes.filter((change) => change.locked).length,
          layerId: layer ? layer.layerId : null,
          layerVersion: layer ? layer.layerVersion : null
        };
      }).sort((left, right) => left.btmName.localeCompare(right.btmName));
      return {revision: await sha256(canonicalJson(save)), btms};
    },

    async getBtm(btmName, options) {
      const f = app();
      if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      const name = String(btmName);
      const save = f.changeStorage.getAutoSave();
      const parsedDefinitions = btmDefinitions();
      if (parsedDefinitions.errors.length > 0) {
        return {error: {code: "BTM_DEFINITIONS_UNAVAILABLE", details: {errors: parsedDefinitions.errors}}};
      }
      const definition = parsedDefinitions.definitions.find((candidate) => candidate.btmName === name) || null;
      const layer = btmLayers(save).get(name) || null;
      if (!definition && !layer) return {error: {code: "BTM_NOT_FOUND", details: {btmName: name}}};
      const changes = layer ? layer.changes : [];
      const items = f.itemsData && f.itemsData.itemsBasetypeDictionary
        ? f.itemsData.itemsBasetypeDictionary
        : null;
      const unknownBaseTypes = (items
        ? changes.filter((change) => !Object.prototype.hasOwnProperty.call(items, change.baseType))
        : [])
        .map((change) => change.baseType)
        .sort();
      const live = liveBtmMatrix(name);
      let tierCount = definition ? definition.tierCount : null;
      let catchall = definition ? definition.catchall : null;
      let totalTiers = tierCount == null ? null : tierCount + (catchall ? 1 : 0);
      let acceptedBaseTypeCount = 0;
      let assignedBaseTypeCount = 0;
      let unassignedBaseTypes = [];
      let assignments = null;
      if (!live.error) {
        const matrix = live.matrix;
        tierCount = matrix.totalTiers != null ? Number(matrix.totalTiers) : tierCount;
        catchall = !!matrix.hasCatchallTier;
        totalTiers = typeof matrix.getTierCount === "function"
          ? Number(matrix.getTierCount())
          : (tierCount == null ? null : tierCount + (catchall ? 1 : 0));
        const initial = matrix.initial_b2t || {};
        const assignedMap = btmAssignments(matrix);
        acceptedBaseTypeCount = Object.keys(initial).length;
        assignedBaseTypeCount = assignedMap.size;
        unassignedBaseTypes = Object.keys(initial)
          .filter((baseType) => !assignedMap.has(baseType))
          .sort();
        if (options && options.includeAssignments) {
          const layerMap = btmLayerMap(layer);
          assignments = Object.keys(initial).sort().map((baseType) => {
            const ids = [...(assignedMap.get(baseType) || new Set())].sort();
            const tier = typeof matrix.getTierOfBaseType === "function"
              ? Number(matrix.getTierOfBaseType(baseType))
              : Number(initial[baseType]);
            const local = layerMap.get(baseType);
            return {
              baseType,
              tier: Number.isFinite(tier) ? tier : Number(initial[baseType]),
              entryIds: ids,
              locked: !!(local && local.mode === 2)
            };
          });
        }
      } else {
        acceptedBaseTypeCount = definition && Array.isArray(definition.tiers)
          ? new Set(definition.tiers.flat()).size
          : 0;
        assignedBaseTypeCount = acceptedBaseTypeCount;
      }
      const allTiers = uniqueNumbers([
        ...(totalTiers != null && totalTiers >= 0 ? Array.from({length: totalTiers}, (_, index) => index) : []),
        ...changes.map((change) => change.tier)
      ]);
      const result = {
        revision: await sha256(canonicalJson(save)),
        btmName: name,
        version: btmVersion(definition, layer),
        tierCount,
        catchall,
        changeCount: changes.length,
        lockedCount: changes.filter((change) => change.locked).length,
        layerId: layer ? layer.layerId : null,
        layerVersion: layer ? layer.layerVersion : null,
        changes,
        tiers: allTiers.map((tier) => ({
          tier,
          baseTypes: changes.filter((change) => change.tier === tier).map((change) => change.baseType).sort()
        })),
        lockedBaseTypes: changes.filter((change) => change.locked).map((change) => change.baseType).sort(),
        unknownBaseTypes,
        totalTiers,
        catchallTier: catchall ? tierCount : null,
        acceptedBaseTypeCount,
        assignedBaseTypeCount,
        unassignedBaseTypes
      };
      return assignments == null ? result : {...result, assignments};
    },

    async applyBtmEdits(btmName, ops, options) {
      const opId = options && options.opId ? String(options.opId) : null;
      if (opId) window.__fbOperation = {busy: true, opId};
      try {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        const beforeRevision = await sha256(canonicalJson(before));
        if (!options || options.expectedRevision !== beforeRevision) {
          return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
        }
        if (!Array.isArray(ops) || ops.length === 0) return {error: {code: "OPS_REQUIRED"}};
        const parsed = btmDefinitions();
        if (parsed.errors.length > 0) {
          return {error: {code: "BTM_DEFINITIONS_UNAVAILABLE", details: {errors: parsed.errors}}};
        }
        const name = String(btmName);
        const definition = parsed.definitions.find((candidate) => candidate.btmName === name) || null;
        if (!definition) return {error: {code: "BTM_NOT_FOUND", details: {btmName: name}}};

        const live = liveBtmMatrix(name);
        let data;
        if (!live.error) {
          data = live.matrix;
        } else {
          const built = buildBtmData(f, definition, before);
          if (built.error) return built;
          data = built.data;
        }
        const liveMatrix = !live.error;
        const initial = data.initial_b2t || {};
        const currentAssignments = btmAssignments(data);
        const beforeLayer = btmLayers(before).get(name) || null;
        const beforeLayerMap = btmLayerMap(beforeLayer);
        const normalTierCount = liveMatrix && data.totalTiers != null
          ? Number(data.totalTiers)
          : Number(definition.tierCount);
        const catchallTier = liveMatrix && data.hasCatchallTier ? normalTierCount : null;
        const maxTier = liveMatrix
          ? (catchallTier == null ? normalTierCount - 1 : catchallTier)
          : definition.tierCount - 1;
        const requested = new Set();
        for (const op of ops) {
          if (!op || typeof op !== "object") return {error: {code: "OPS_INVALID"}};
          const baseType = String(op.baseType == null ? "" : op.baseType);
          if (baseType === "") return {error: {code: "BASE_TYPE_NOT_FOUND", details: {baseType}}};
          if (requested.has(baseType)) {
            return {error: {code: "DUPLICATE_TARGET", details: {baseType}}};
          }
          requested.add(baseType);
          const hasInitial = Object.prototype.hasOwnProperty.call(initial, baseType);
          const hasLayer = beforeLayerMap.has(baseType);
          if (!hasInitial) {
            return {
              error: {
                code: liveMatrix ? "BASE_TYPE_NOT_IN_BTM" : (hasLayer ? "BASE_TYPE_NOT_APPLICABLE" : "BASE_TYPE_NOT_FOUND"),
                details: {
                  baseType,
                  btmName: name,
                  ...(liveMatrix ? {acceptedBaseTypeCount: Object.keys(initial).length} : {})
                }
              }
            };
          }
          const assigned = currentAssignments.has(baseType);
          if (op.op === "add") {
            if (assigned) return {error: {code: "BASE_TYPE_ALREADY_ASSIGNED", details: {baseType, tier: data.getTierOfBaseType ? data.getTierOfBaseType(baseType) : null}}};
          } else if (op.op === "remove") {
            if (catchallTier == null) {
              return {error: {code: "BTM_CATCHALL_UNAVAILABLE", details: {baseType, btmName: name}}};
            }
            if (!assigned) {
              return {error: {code: "BASE_TYPE_NOT_ASSIGNED", details: {baseType, btmName: name}}};
            }
          } else if (op.op === "set") {
            if (!liveMatrix && !assigned) {
              return {error: {code: "BASE_TYPE_NOT_APPLICABLE", details: {baseType}}};
            }
          } else if (op.op !== "clear") {
            return {error: {code: "OPS_INVALID", details: {op: op.op}}};
          }
          if (op.op === "add" || op.op === "set") {
            const tier = Number(op.tier);
            const mode = op.mode == null ? 0 : Number(op.mode);
            if (!Number.isInteger(tier) || tier < 0 || tier > maxTier) {
              return {error: {code: "TIER_OUT_OF_RANGE", details: {baseType, tier, minTier: 0, maxTier}}};
            }
            if (tier !== catchallTier) {
              if (!Array.isArray(definition.tiers[tier]) || definition.tiers[tier].length === 0) {
                return {error: {code: "TIER_EMPTY", details: {baseType, tier}}};
              }
              if (!btmTierRepresents(data, tier, baseType)) {
                return {error: {code: "BTM_TIER_NOT_REPRESENTABLE", details: {baseType, tier, btmName: name}}};
              }
            }
            if (mode !== 0 && mode !== 2) {
              return {error: {code: "BTM_MODE_INVALID", details: {baseType, mode}}};
            }
          }
        }

        const beforeAssignments = btmAssignments(data);
        const entryTiers = btmEntryTiers(data);
        try {
          for (const op of ops) {
            if (op.op === "clear") {
              await data.setBatch({[op.baseType]: Number(initial[op.baseType])}, 0);
            } else if (op.op === "remove") {
              await data.setBatch({[op.baseType]: Number(catchallTier)}, 0);
            } else {
              await data.setBatch({[op.baseType]: Number(op.tier)}, op.mode == null ? 0 : Number(op.mode));
            }
          }
          data.updateChanges();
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
        const afterLayer = btmLayers(after).get(name) || null;
        const layerChanges = btmLayerDiff(beforeLayer, afterLayer);
        const unexpectedLayer = layerChanges.filter((change) => !requested.has(change.baseType));
        const afterMap = btmLayerMap(afterLayer);
        const afterAssignments = btmAssignments(data);
        const problems = [];
        for (const op of ops) {
          const baseType = String(op.baseType);
          const initialTier = Number(initial[baseType]);
          const expectedTier = op.op === "clear"
            ? initialTier
            : op.op === "remove"
              ? catchallTier
              : Number(op.tier);
          const ids = afterAssignments.get(baseType) || new Set();
          if (expectedTier === catchallTier) {
            if (ids.size !== 0) {
              problems.push({baseType, reason: "assigned to catchall", entryIds: [...ids]});
            }
          } else {
            if (ids.size === 0) problems.push({baseType, reason: "not assigned"});
            for (const entryId of ids) {
              if (entryTiers.get(entryId) !== expectedTier) {
                problems.push({
                  baseType,
                  entryId,
                  reason: "wrong tier entry",
                  actual: entryTiers.get(entryId) ?? null,
                  expected: expectedTier
                });
              }
            }
          }
          const to = afterMap.get(baseType) || null;
          const expectedMode = (op.op === "set" || op.op === "add") && op.mode != null ? Number(op.mode) : 0;
          const expectLayerEntry = expectedTier !== initialTier || expectedMode !== 0;
          if (expectLayerEntry) {
            if (!to || to.tier !== expectedTier || to.mode !== expectedMode) {
              problems.push({baseType, reason: "layer mismatch", actual: to, expected: {tier: expectedTier, mode: expectedMode}});
            }
          } else if (to && !(to.tier === initialTier && to.mode === 0)) {
            problems.push({baseType, reason: "unexpected layer entry", actual: to});
          }
        }
        for (const [baseType, ids] of beforeAssignments) {
          if (requested.has(baseType)) continue;
          const now = afterAssignments.get(baseType) || new Set();
          if ([...ids].sort().join("|") !== [...now].sort().join("|")) {
            problems.push({baseType, reason: "unexpected assignment change"});
          }
        }
        for (const baseType of afterAssignments.keys()) {
          if (!beforeAssignments.has(baseType) && !requested.has(baseType)) {
            problems.push({baseType, reason: "new unexpected assignment"});
          }
        }
        const changedKeys = changedSaveKeys(before, after);
        const allowedPrefix = "dynamic|" + name + "|";
        // BTM writes re-enable/disable tier rules through ShowHide as a side effect.
        const unexpectedKeys = changedKeys.filter(
          (key) => !key.startsWith(allowedPrefix) && !key.endsWith("|ShowHide"),
        );
        if (unexpectedLayer.length > 0 || problems.length > 0 || unexpectedKeys.length > 0) {
          const restored = await restoreState(before);
          return {
            error: {
              code: restored.ok ? "POSTCONDITION_FAILED" : "ROLLBACK_FAILED",
              details: {
                rolledBack: restored.ok,
                restoreError: restored.message,
                unexpectedLayer,
                problems,
                unexpectedKeys
              }
            }
          };
        }

        const beforeMap = btmLayerMap(beforeLayer);
        const effective = [];
        for (const op of ops) {
          const baseType = String(op.baseType);
          const initialTier = Number(initial[baseType]);
          const from = beforeMap.get(baseType) || {tier: initialTier, mode: 0};
          const to = afterMap.get(baseType) || {tier: initialTier, mode: 0};
          if (from.tier !== to.tier || from.mode !== to.mode) {
            effective.push({baseType, from, to});
          }
        }
        if (effective.length === 0) {
          const beforeContent = contentFingerprint(before);
          const afterContent = contentFingerprint(after);
          const contentChanged = beforeContent == null || afterContent == null || beforeContent !== afterContent;
          if (contentChanged) {
            const redundantBases = new Set();
            const allRedundant = layerChanges.length > 0 && layerChanges.every((change) => {
              const initialTier = Number(initial[change.baseType]);
              const redundant = requested.has(change.baseType) &&
                change.to == null &&
                change.from != null &&
                change.from.tier === initialTier &&
                change.from.mode === 0;
              if (redundant) redundantBases.add(change.baseType);
              return redundant;
            });
            const normalizedBefore = allRedundant ? normalizedBtmContent(before, name, redundantBases) : null;
            const explained = normalizedBefore != null && afterContent != null && normalizedBefore === afterContent;
            const restored = await restoreState(before);
            if (!restored.ok) {
              return {
                error: {
                  code: "ROLLBACK_FAILED",
                  details: {reason: "no effective changes", restoreError: restored.message}
                }
              };
            }
            if (!explained) {
              return {
                error: {
                  code: "POSTCONDITION_FAILED",
                  details: {
                    reason: "content changed without effective changes",
                    rolledBack: true,
                    changedKeys,
                    layerChanges
                  }
                }
              };
            }
          }
          return {error: {code: "NO_CHANGES"}};
        }
        if (options.dryRun) {
          const restored = await restoreState(before);
          if (!restored.ok) {
            return {error: {code: "ROLLBACK_FAILED", details: {stage: "dryRun", restoreError: restored.message}}};
          }
          const restoredSave = f.changeStorage.getAutoSave();
          const restoredRevision = await sha256(canonicalJson(restoredSave));
          return {
            data: {
              beforeRevision,
              revision: restoredRevision,
              changes: effective,
              dryRun: true,
              saveState: restoredSave
            }
          };
        }
        return {
          data: {
            beforeRevision,
            revision: afterRevision,
            changes: effective,
            dryRun: false,
            saveState: after
          }
        };
      } finally {
        if (opId) window.__fbOperation = {busy: false, opId};
      }
    },

    listRules(filter) {
      const f = app();
      if (!f || !f.isLoaded || !f.loggedGlobals || !f.loggedGlobals.OptionBasedItems) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const options = f.loggedGlobals.OptionBasedItems;
      const query = filter && filter.query ? String(filter.query).toLowerCase() : null;
      const deltas = deltaKeys(f.changeStorage.getAutoSave());
      const lintSections = sectionMap(f.filterData.filterEntries, targetMap(f.changeStorage.getAutoSave()));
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
          section: lintSections.get(String(entry.entryId)) ?? null,
          style: styleOf(entry)
        });
      }
      if (query) rules = rules.filter((rule) => (rule.name + " " + rule.itemTag).toLowerCase().includes(query));
      if (filter && filter.type) rules = rules.filter((rule) => rule.type === filter.type);
      if (filter && filter.tier) rules = rules.filter((rule) => rule.tier === filter.tier);
      if (filter && filter.section) rules = rules.filter((rule) => rule.section === filter.section);
      if (filter && filter.activeOnly) rules = rules.filter((rule) => rule.activeAtCurrentStrictness);
      if (filter && filter.hasDelta) rules = rules.filter((rule) => rule.hasDelta);
      rules.sort((a, b) => a.name.localeCompare(b.name));
      const offset = filter && filter.cursor ? Number(filter.cursor) : 0;
      const limit = Math.max(1, Math.min(filter && filter.limit ? Number(filter.limit) : 50, 100));
      const page = rules.slice(offset, offset + limit);
      return {rules: page, nextCursor: offset + limit < rules.length ? String(offset + limit) : null};
    },

    suggestContrast(entryId) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const wanted = String(entryId == null ? "" : entryId);
      const entry = f.filterData && Array.isArray(f.filterData.filterEntries)
        ? f.filterData.filterEntries.find((candidate) => String(candidate.entryId) === wanted)
        : null;
      if (!entry) return {error: {code: "ENTRY_NOT_FOUND", details: {entryId: wanted}}};
      const style = styleOf(entry);
      const foreground = parseRgbColor(style.textColor) || {r: 255, g: 255, b: 255, a: 1};
      const background = parseRgbColor(style.backgroundColor) || {r: 0, g: 0, b: 0, a: 1};
      const current = contrastRatio(foreground, background);
      const white = {r: 255, g: 255, b: 255, a: 1};
      const black = {r: 0, g: 0, b: 0, a: 1};
      const suggestions = [
        {textColor: "#ffffff", backgroundColor: style.backgroundColor, ratio: contrastRatio(white, background)},
        {textColor: "#000000", backgroundColor: style.backgroundColor, ratio: contrastRatio(black, background)},
        {textColor: style.textColor, backgroundColor: "#000000", ratio: contrastRatio(foreground, black)},
        {textColor: style.textColor, backgroundColor: "#ffffff", ratio: contrastRatio(foreground, white)}
      ].sort((left, right) => right.ratio - left.ratio);
      return {
        entryId: wanted,
        name: displayNameOf(entry),
        current: {
          textColor: style.textColor,
          backgroundColor: style.backgroundColor,
          ratio: Number(current.toFixed(2))
        },
        suggestions: suggestions.map((suggestion) => ({
          ...suggestion,
          ratio: Number(suggestion.ratio.toFixed(2))
        }))
      };
    },

    findUncoveredBaseTypes(input) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const dictionary = f.itemsData && f.itemsData.itemsBasetypeDictionary
        ? Object.keys(f.itemsData.itemsBasetypeDictionary)
        : [];
      const covered = new Set();
      for (const entry of f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : []) {
        const values = safeDynamic(entry, "BaseType", 1, []);
        for (const value of Array.isArray(values) ? values : []) covered.add(String(value));
      }
      const limit = Math.max(1, Math.min(Number(input && input.limit) || 200, 1000));
      const uncovered = dictionary.filter((baseType) => !covered.has(baseType)).sort();
      return {
        total: uncovered.length,
        dictionarySize: dictionary.length,
        coveredCount: covered.size,
        baseTypes: uncovered.slice(0, limit),
        truncated: uncovered.length > limit
      };
    },

    coverageReport(baseTypes) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const wanted = Array.isArray(baseTypes) ? baseTypes.map(String).filter((value) => value.length > 0) : [];
      if (wanted.length === 0) return {error: {code: "BASE_TYPE_REQUIRED"}};
      const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
      const save = f.changeStorage.getAutoSave();
      const sections = sectionMap(entries, targetMap(save));
      const report = wanted.slice(0, 200).map((baseType) => {
        const needle = baseType.toLowerCase();
        const rules = [];
        for (const entry of entries) {
          const values = safeDynamic(entry, "BaseType", 1, []);
          if (!Array.isArray(values) || !values.some((value) => String(value).toLowerCase() === needle)) continue;
          rules.push({
            entryId: String(entry.entryId),
            name: displayNameOf(entry),
            kind: entryKind(entry),
            tier: entry.tierTagTier == null ? null : String(entry.tierTagTier),
            section: sections.get(String(entry.entryId)) ?? null,
            active: typeof entry.isActive_ForUser === "function" ? !!entry.isActive_ForUser() : true,
            showHide: safeDynamic(entry, "ShowHide")
          });
        }
        return {baseType, ruleCount: rules.length, rules: rules.slice(0, 50)};
      });
      return {
        revision: null,
        requested: wanted.length,
        covered: report.filter((item) => item.ruleCount > 0).length,
        uncovered: report.filter((item) => item.ruleCount === 0).map((item) => item.baseType),
        report
      };
    },

    searchRules(filter) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const entries = f.filterData && Array.isArray(f.filterData.filterEntries) ? f.filterData.filterEntries : [];
      const save = f.changeStorage.getAutoSave();
      const sections = sectionMap(entries, targetMap(save));
      const wanted = (value, input) => {
        if (input == null || String(input).length === 0) return true;
        const needle = String(input).toLowerCase();
        const values = Array.isArray(value) ? value : (value == null ? [] : [value]);
        return values.some((item) => String(item).toLowerCase() === needle);
      };
      const query = filter && filter.query ? String(filter.query).toLowerCase() : null;
      const ident = filter && filter.ident ? String(filter.ident) : null;
      const identValue = filter && filter.value != null ? String(filter.value).toLowerCase() : null;
      const limit = Math.max(1, Math.min(Number(filter && filter.limit) || 50, 200));
      const offset = Math.max(0, Number(filter && filter.offset) || 0);
      const rules = [];
      for (const entry of entries) {
        const kind = entryKind(entry);
        if (kind !== "catalog" && kind !== "custom" && kind !== "tier") continue;
        const conditions = entryConditions(entry);
        const baseTypeCondition = conditions.find((condition) => condition.ident === "BaseType");
        const classCondition = conditions.find((condition) => condition.ident === "Class");
        const rarityCondition = conditions.find((condition) => condition.ident === "Rarity");
        if (filter && filter.baseType != null && !wanted(baseTypeCondition && baseTypeCondition.value, filter.baseType)) continue;
        if (filter && filter.class != null && !wanted(classCondition && classCondition.value, filter.class)) continue;
        if (filter && filter.rarity != null && !wanted(rarityCondition && rarityCondition.value, filter.rarity)) continue;
        if (ident != null && identValue != null) {
          const hit = conditions.some((condition) =>
            condition.ident === ident && JSON.stringify(condition.value == null ? null : condition.value).toLowerCase().includes(identValue)
          );
          if (!hit) continue;
        }
        if (filter && filter.tier != null) {
          const tier = entry.tierTagTier == null ? "" : String(entry.tierTagTier);
          if (tier !== String(filter.tier)) continue;
        }
        if (filter && filter.section != null) {
          const section = sections.get(String(entry.entryId));
          if (String(section == null ? "" : section) !== String(filter.section)) continue;
        }
        const name = displayNameOf(entry);
        if (query != null && !(name + " " + String(entry.entryId) + " " + (entry.tierTagType || "")).toLowerCase().includes(query)) {
          continue;
        }
        rules.push({
          entryId: String(entry.entryId),
          name,
          kind,
          tierType: entry.tierTagType == null ? null : String(entry.tierTagType),
          tier: entry.tierTagTier == null ? null : String(entry.tierTagTier),
          section: sections.get(String(entry.entryId)) ?? null,
          active: typeof entry.isActive_ForUser === "function" ? !!entry.isActive_ForUser() : true,
          showHide: safeDynamic(entry, "ShowHide"),
          style: styleOf(entry),
          conditions: conditions.map((condition) => ({
            ident: condition.ident,
            kind: condition.kind,
            operator: condition.operator,
            value: condition.value
          }))
        });
      }
      return {
        revision: null,
        total: rules.length,
        rules: rules.slice(offset, offset + limit)
      };
    },

    async findBaseType(baseType) {
      const f = app();
      const gate = requireLoaded(f);
      if (gate) return gate;
      const needle = String(baseType == null ? "" : baseType).trim();
      if (needle.length === 0) return {error: {code: "BASE_TYPE_REQUIRED"}};
      const found = this.searchRules({baseType: needle, limit: 200});
      if (found && found.error) return found;
      const tierLists = [];
      try {
        const lists = f.filterData.tierListData && f.filterData.tierListData.tierLists
          ? f.filterData.tierListData.tierLists
          : {};
        for (const tierListId of Object.keys(lists)) {
          const list = lists[tierListId];
          for (const entry of list && Array.isArray(list.filterEntries) ? list.filterEntries : []) {
            const values = safeDynamic(entry, "BaseType", 1, []);
            if (Array.isArray(values) && values.some((value) => String(value).toLowerCase() === needle.toLowerCase())) {
              tierLists.push({
                tierListId: String(tierListId),
                tier: entry.tierTagTier == null ? null : String(entry.tierTagTier),
                entryId: String(entry.entryId),
                locked: typeof entry.getTierList === "function" && entry.getTierList() && typeof entry.getTierList().isItemLocked === "function"
                  ? !!entry.getTierList().isItemLocked(needle)
                  : false
              });
            }
          }
        }
      } catch (error) {
        // Tier-list introspection is best effort.
      }
      const btmLayersFound = [];
      try {
        const layers = btmLayers(f.changeStorage.getAutoSave());
        for (const [btmName, layer] of layers) {
          for (const change of layer && Array.isArray(layer.changes) ? layer.changes : []) {
            if (change && String(change.baseType || "").toLowerCase() === needle.toLowerCase()) {
              btmLayersFound.push({btmName: String(btmName), tier: change.tier, mode: change.mode, locked: !!change.locked});
            }
          }
        }
      } catch (error) {
        // BTM introspection is best effort.
      }
      return {
        baseType: needle,
        total: found.total,
        rules: found.rules,
        tierLists,
        btmLayers: btmLayersFound,
        revision: await sha256(canonicalJson(f.changeStorage.getAutoSave()))
      };
    },

    async filterStats() {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const entries = f.filterData.filterEntries;
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const targets = targetMap(save);
      const sections = sectionMap(entries, targets);
      const kinds = {};
      const dataTypes = {};
      const sectionCounts = {};
      const textColors = {};
      const borderColors = {};
      const backgroundColors = {};
      const fontSizes = {};
      const sounds = {};
      const effects = {};
      const minimaps = {};
      const styleCombos = {};
      let visible = 0;
      let hidden = 0;
      let inactive = 0;
      let frozen = 0;
      let disableDropSound = 0;
      const baseTypes = new Set();
      const bump = (map, key) => {
        if (key == null || key === "") return;
        map[key] = (map[key] || 0) + 1;
      };
      for (const entry of entries) {
        const kind = entryKind(entry);
        bump(kinds, kind);
        bump(dataTypes, entry && entry.dataType ? String(entry.dataType) : "unknown");
        const section = sections.get(String(entry && entry.entryId != null ? entry.entryId : ""));
        bump(sectionCounts, section == null ? "" : String(section));
        let active = true;
        try { active = typeof entry.isActive_ForUser === "function" ? !!entry.isActive_ForUser() : true; } catch (error) { active = true; }
        if (!active) inactive++;
        if (isFrozen(entry)) frozen++;
        const showHide = safeDynamic(entry, "ShowHide");
        if (kind === "catalog" || kind === "custom") {
          if (showHide === "Show") visible++;
          else if (showHide === "Hide" || showHide === "Minimal") hidden++;
        }
        const style = styleOf(entry);
        if (style.textColor) bump(textColors, style.textColor);
        if (style.borderColor) bump(borderColors, style.borderColor);
        if (style.backgroundColor) bump(backgroundColors, style.backgroundColor);
        if (style.fontSize != null) bump(fontSizes, String(style.fontSize));
        const sound = soundOf(entry);
        if (sound) bump(sounds, JSON.stringify(sound));
        const effect = normalizeEffect(safeDynamic(entry, "PlayEffect"));
        if (effect) bump(effects, JSON.stringify(effect));
        const minimap = normalizeMinimap(safeDynamic(entry, "MinimapIcon"));
        if (minimap) bump(minimaps, JSON.stringify(minimap));
        const combo = styleComboOf(entry);
        if (combo) bump(styleCombos, combo);
        if (safeDynamic(entry, "DisableDropSound") === true) disableDropSound++;
        const dynamicBaseTypes = safeDynamic(entry, "BaseType");
        if (Array.isArray(dynamicBaseTypes)) {
          for (const baseType of dynamicBaseTypes) {
            if (baseType != null && String(baseType).length > 0) baseTypes.add(String(baseType));
          }
        }
      }
      let compiled = "";
      try { compiled = String(f.filterData.compileFullText() || ""); } catch (error) { compiled = ""; }
      const compiledLines = compiled.length === 0 ? 0 : compiled.split(/\r?\n/).length;
      return {
        revision,
        entryCount: entries.length,
        ruleCount: (kinds.catalog || 0) + (kinds.custom || 0),
        kinds,
        dataTypes,
        sections: sectionCounts,
        visibility: {visible, hidden, inactive, frozen, disableDropSound},
        styles: {
          textColors,
          borderColors,
          backgroundColors,
          fontSizes,
          styleCombos
        },
        actions: {sounds, effects, minimaps},
        uniqueBaseTypes: baseTypes.size,
        compiled: {bytes: compiled.length, lines: compiledLines},
        changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
        tierListCount: f.filterData.tierListData && f.filterData.tierListData.tierLists
          ? Object.keys(f.filterData.tierListData.tierLists).length
          : 0
      };
    },

    async lintFilter(options) {
      const f = app();
      if (!f || !f.isLoaded || !f.filterData || !Array.isArray(f.filterData.filterEntries)) {
        return {error: {code: "FILTERBLADE_NOT_LOADED"}};
      }
      const save = f.changeStorage.getAutoSave();
      const revision = await sha256(canonicalJson(save));
      const maxLineLength = Math.max(80, Math.min(Number(options && options.maxLineLength) || 4096, 65536));
      const maxIssues = Math.max(1, Math.min(Number(options && options.maxIssues) || 200, 1000));
      const maxConditions = Math.max(0, Math.min(Number(options && options.maxConditions) || 0, 1000));
      const maxConditionLines = Math.max(0, Math.min(Number(options && options.maxConditionLines) || 0, 1000));
      const issues = [];
      let truncated = false;
      const add = (issue) => {
        if (issues.length >= maxIssues) {
          truncated = true;
          return;
        }
        issues.push(issue);
      };
      const rules = [];
      const entries = f.filterData.filterEntries;
      const lintSections = sectionMap(entries, targetMap(save));
      for (let order = 0; order < entries.length; order++) {
        const entry = entries[order];
        const kind = entryKind(entry);
        if (kind !== "catalog" && kind !== "custom") continue;
        if (kind === "custom" && isFrozen(entry)) continue;
        let active = true;
        try {
          active = typeof entry.isActive_ForUser === "function" ? entry.isActive_ForUser() : true;
        } catch (error) {
          active = true;
        }
        if (!active) continue;
        let raw = "";
        try {
          raw = typeof entry.compileFullText === "function" ? entry.compileFullText(false, "filter") : "";
        } catch (error) {
          raw = "";
        }
        const hasActiveText = raw.split(/\r?\n/).some((line) => {
          const trimmed = line.trim();
          return trimmed.length > 0 && !trimmed.startsWith("#");
        });
        if (!hasActiveText) continue;
        let showHide = null;
        try {
          showHide = entry.getDynamicValue("ShowHide");
        } catch (error) {
          showHide = null;
        }
        rules.push({
          order,
          entryId: String(entry.entryId),
          name: typeof entry.getDisplayName === "function" ? entry.getDisplayName() : String(entry.entryId),
          kind,
          raw,
          showHide,
          conditions: entryConditions(entry),
          style: styleOf(entry),
          sound: soundOf(entry),
          effect: normalizeEffect(safeDynamic(entry, "PlayEffect")),
          minimap: normalizeMinimap(safeDynamic(entry, "MinimapIcon")),
          disableDropSound: safeDynamic(entry, "DisableDropSound") === true,
          styleCombo: styleComboOf(entry),
          section: lintSections.get(String(entry.entryId)) ?? null
        });
      }
      if (rules.length === 0) {
        add({
          severity: "error",
          code: "NO_RULES",
          message: "The loaded filter has no catalog or custom rules.",
          entryId: "",
          ruleName: "",
          order: -1
        });
      }
      const seenRaw = new Map();
      const seenConditions = new Map();
      let catchAll = null;
      for (const rule of rules) {
        const base = {entryId: rule.entryId, ruleName: rule.name, order: rule.order};
        if (rule.styleCombo && !styleComboExists(rule.styleCombo)) {
          add({
            ...base,
            severity: "warning",
            code: "INVALID_STYLE_COMBO",
            message: "Style combo " + rule.styleCombo + " does not exist.",
            property: "styleCombo"
          });
        }
        if (rule.sound && (rule.sound.ident === "CustomAlertSound" || rule.sound.ident === "CommunitySound") &&
            typeof CustomSoundFileSetup !== "undefined" &&
            CustomSoundFileSetup.getIndexOfName(String(rule.sound.id)) < 0) {
          add({
            ...base,
            severity: "warning",
            code: "MISSING_CUSTOM_SOUND",
            message: "Custom sound " + String(rule.sound.id) + " is not registered in this session.",
            property: "sound"
          });
        }
        for (const condition of rule.conditions) {
          if (condition.ident === "BaseType" && Array.isArray(condition.value) && condition.value.length === 0) {
            add({
              ...base,
              severity: "warning",
              code: "EMPTY_BASE_TYPE_LIST",
              message: "BaseType condition has an empty list.",
              property: "BaseType"
            });
          }
        }
        if (rule.showHide === "Show") {
          const foreground = parseRgbColor(rule.style && rule.style.textColor);
          const background = parseRgbColor(rule.style && rule.style.backgroundColor);
          if (foreground && background && background.a >= 0.8) {
            const ratio = contrastRatio(foreground, background);
            if (ratio < 2) {
              add({
                ...base,
                severity: "warning",
                code: "LOW_CONTRAST",
                message: "Text/background contrast is " + ratio.toFixed(2) + " (minimum 2.0).",
                contrast: Number(ratio.toFixed(2)),
                textColor: rule.style.textColor,
                backgroundColor: rule.style.backgroundColor
              });
            }
          }
        }
        const normalized = rule.raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith("#"))
          .join("\n");
        if (normalized.length > 0) {
          const previous = seenRaw.get(normalized);
          if (previous) {
            add({
              ...base,
              severity: "warning",
              code: "DUPLICATE_RULE",
              message: "Rule is identical to " + previous.name + " (entry " + previous.entryId + ").",
              firstEntryId: previous.entryId
            });
          } else {
            seenRaw.set(normalized, rule);
          }
        }
        const conditionKeys = new Map();
        for (const condition of rule.conditions) {
          const key = [condition.ident, condition.kind, JSON.stringify(condition.operator), JSON.stringify(condition.value)].join("|");
          if (conditionKeys.has(key)) {
            add({
              ...base,
              severity: "warning",
              code: "DUPLICATE_CONDITION",
              message: "Duplicate " + condition.ident + " condition at line " + (condition.lineIndex + 1) + ".",
              property: condition.ident,
              line: condition.lineIndex + 1
            });
          } else {
            conditionKeys.set(key, true);
          }
        }
        const conditionKey = rule.conditions
          .map((condition) => [condition.ident, condition.kind, JSON.stringify(condition.operator), JSON.stringify(condition.value)].join("|"))
          .join(";");
        if (conditionKey.length > 0) {
          const previous = seenConditions.get(conditionKey);
          if (previous && previous.showHide !== rule.showHide) {
            add({
              ...base,
              severity: "error",
              code: "SHADOWED_RULE",
              message: "Same conditions as " + previous.name + " (entry " + previous.entryId + ") with a different action; this rule can never match.",
              firstEntryId: previous.entryId,
              conditions: rule.conditions.map((condition) => ({
                ident: condition.ident,
                kind: condition.kind,
                operator: condition.operator,
                value: condition.value
              }))
            });
          } else if (!previous) {
            seenConditions.set(conditionKey, rule);
          }
        }
        const conditionCount = rule.conditions.filter((condition) => condition.kind === "condition").length;
        if (maxConditions > 0 && conditionCount > maxConditions) {
          add({
            ...base,
            severity: "warning",
            code: "CONDITION_LIMIT",
            message: "Rule has " + conditionCount + " conditions (limit " + maxConditions + ").",
            property: "conditions"
          });
        }
        const conditionLines = new Set(
          rule.conditions
            .filter((condition) => condition.kind === "condition")
            .map((condition) => condition.lineIndex),
        ).size;
        if (maxConditionLines > 0 && conditionLines > maxConditionLines) {
          add({
            ...base,
            severity: "warning",
            code: "CONDITION_LINE_LIMIT",
            message: "Rule has " + conditionLines + " condition lines (limit " + maxConditionLines + ").",
            property: "conditionLines"
          });
        }
        for (const condition of rule.conditions) {
          if (condition.ident !== "BaseType" || !Array.isArray(condition.value)) continue;
          const seenValues = new Set();
          const duplicate = condition.value.map((value) => String(value).toLowerCase()).find((value) => {
            if (seenValues.has(value)) return true;
            seenValues.add(value);
            return false;
          });
          if (duplicate != null) {
            add({
              ...base,
              severity: "warning",
              code: "DUPLICATE_BASE_TYPE",
              message: "BaseType lists " + duplicate + " more than once.",
              property: "BaseType"
            });
          }
        }
        const conditionIdents = new Set(rule.conditions.map((condition) => condition.ident));
        const seenActionLines = new Set();
        for (const line of rule.raw.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed === "" || trimmed.startsWith("#")) continue;
          const token = trimmed.split(/\s+/)[0];
          if (token === "Show" || token === "Hide" || token === "Continue" || conditionIdents.has(token)) continue;
          if (seenActionLines.has(trimmed)) {
            add({
              ...base,
              severity: "warning",
              code: "DUPLICATE_ACTION",
              message: "Action line is repeated: " + trimmed,
              property: token
            });
          } else {
            seenActionLines.add(trimmed);
          }
        }
        if (rule.conditions.length === 0 && (rule.showHide === "Show" || rule.showHide === "Hide")) {
          if (catchAll == null) catchAll = rule;
        } else if (catchAll != null && rule.order > catchAll.order) {
          add({
            ...base,
            severity: "error",
            code: "UNREACHABLE_RULE",
            message: "Unreachable because " + catchAll.name + " (entry " + catchAll.entryId + ") is a catch-all with no conditions.",
            firstEntryId: catchAll.entryId
          });
        }
        const lines = rule.raw.split(/\r?\n/);
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
          const line = lines[lineIndex];
          if (line.trim().startsWith("#")) continue;
          if (line.length > maxLineLength) {
            add({
              ...base,
              severity: "warning",
              code: "LINE_TOO_LONG",
              message: "Line " + (lineIndex + 1) + " is " + line.length + " characters (limit " + maxLineLength + ").",
              line: lineIndex + 1,
              length: line.length
            });
          }
        }
      }
      const styleGroups = new Map();
      for (const rule of rules) {
        const signature = JSON.stringify([
          rule.style ? rule.style.textColor : null,
          rule.style ? rule.style.borderColor : null,
          rule.style ? rule.style.backgroundColor : null,
          rule.style ? rule.style.fontSize : null,
          rule.sound,
          rule.effect,
          rule.minimap,
          rule.disableDropSound,
          rule.styleCombo
        ]);
        if (!styleGroups.has(signature)) styleGroups.set(signature, []);
        styleGroups.get(signature).push(rule);
      }
      for (const group of styleGroups.values()) {
        if (group.length < 10) continue;
        add({
          severity: "warning",
          code: "DUPLICATE_STYLE",
          message: group.length + " rules share the identical full style; consider a style combo or theme.",
          entryId: group[0].entryId,
          ruleName: group[0].name,
          order: group[0].order,
          count: group.length,
          entryIds: group.slice(0, 20).map((rule) => rule.entryId)
        });
      }
      try {
        const tierLists = f.filterData.tierListData && f.filterData.tierListData.tierLists
          ? f.filterData.tierListData.tierLists
          : null;
        const baseToLists = new Map();
        for (const tierListId of Object.keys(tierLists || {})) {
          const list = tierLists[tierListId];
          for (const entry of list && Array.isArray(list.filterEntries) ? list.filterEntries : []) {
            const values = safeDynamic(entry, "BaseType", 1, []);
            for (const baseType of Array.isArray(values) ? values : []) {
              const key = String(baseType);
              if (key.length === 0) continue;
              if (!baseToLists.has(key)) baseToLists.set(key, new Set());
              baseToLists.get(key).add(String(tierListId));
            }
          }
        }
        for (const [baseType, ids] of baseToLists) {
          if (ids.size < 2) continue;
          add({
            severity: "warning",
            code: "TIER_LIST_DUPLICATE_BASE",
            message: "BaseType " + baseType + " appears in multiple tier lists: " + [...ids].join(", "),
            entryId: "",
            ruleName: "",
            order: -1,
            property: "BaseType",
            baseType,
            tierListIds: [...ids]
          });
        }
      } catch (error) {
        // Tier-list introspection is best effort; never fail the lint.
      }
      try {
        const layers = btmLayers(save);
        const baseToBtms = new Map();
        for (const [btmName, layer] of layers) {
          for (const change of layer && Array.isArray(layer.changes) ? layer.changes : []) {
            const baseType = change && change.baseType != null ? String(change.baseType) : "";
            if (baseType.length === 0) continue;
            if (!baseToBtms.has(baseType)) baseToBtms.set(baseType, new Set());
            baseToBtms.get(baseType).add(String(btmName));
          }
        }
        for (const [baseType, names] of baseToBtms) {
          if (names.size < 2) continue;
          add({
            severity: "warning",
            code: "BTM_MULTI_TIER",
            message: "BaseType " + baseType + " is assigned in multiple BTM layers: " + [...names].join(", "),
            entryId: "",
            ruleName: "",
            order: -1,
            property: "BaseType",
            baseType,
            btmNames: [...names]
          });
        }
      } catch (error) {
        // BTM introspection is best effort; never fail the lint.
      }
      const summary = {error: 0, warning: 0, info: 0};
      for (const issue of issues) summary[issue.severity] += 1;
      return {
        revision,
        ok: summary.error === 0,
        ruleCount: rules.length,
        issues,
        summary,
        truncated
      };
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
            // Do not call BackendFacade.receiveProfileSaveState here. It is a
            // UI entry point; on the live site it can replace the editor's
            // current filter, which would make save/delete mutate the page.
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
        let uiError = null;
        let resultState = null;
        try {
          resultState = await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
        } catch (error) {
          uiError = String(error && error.message ? error.message : error);
        }
        let actualName = resultState && resultState.save_state_name
          ? String(resultState.save_state_name)
          : String(target.save_state_name);
        let actualIteration = resultState && resultState.iteration_count != null
          ? Number(resultState.iteration_count)
          : Number(target.iteration_count) || 0;
        if (uiError != null) {
          let saved = null;
          for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
            const listed = await this.myFiltersList();
            saved = !listed.error && Array.isArray(listed.filters)
              ? listed.filters
                  .filter((filter) => filter.displayName === String(target.display_name))
                  .sort((left, right) => right.dateModified - left.dateModified)[0] || null
              : null;
            if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
          }
          if (saved) {
            actualName = saved.saveStateName;
            actualIteration = saved.iterationCount;
          }
          if (!saved) {
            return {error: {code: "MY_FILTERS_SAVE_FAILED", message: uiError}};
          }
        }
        return {
          saveStateName: actualName,
          iterationCount: actualIteration,
          revision: await sha256(canonicalJson(current))
        };
      });
    },

    async myFiltersRename(name, newName, expectedIterationCount) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const fresh = await this.myFiltersGet(name);
      if (fresh.error) return fresh;
      const existing = fresh.saveState;
      if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}};
      if (expectedIterationCount != null && existing.iteration_count !== expectedIterationCount) {
        return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}};
      }
      const target = JSON.parse(JSON.stringify(existing));
      target.display_name = String(newName);
      target.date_modified = Date.now();
      let uiError = null;
      let resultState = null;
      try {
        resultState = await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
      } catch (error) {
        uiError = String(error && error.message ? error.message : error);
      }
      let actualIteration = resultState && resultState.iteration_count != null
        ? Number(resultState.iteration_count)
        : Number(target.iteration_count) || 0;
      if (uiError != null) {
        let saved = null;
        for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
          const listed = await this.myFiltersList();
          saved = !listed.error && Array.isArray(listed.filters)
            ? listed.filters.find((filter) => filter.saveStateName === name && filter.displayName === String(newName)) || null
            : null;
          if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!saved) {
          return {error: {code: "MY_FILTERS_RENAME_FAILED", message: uiError}};
        }
        actualIteration = saved.iterationCount;
      }
      return {
        saveStateName: String(target.save_state_name),
        displayName: String(target.display_name),
        iterationCount: actualIteration
      };
    },

    async myFiltersSharing(name) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const fresh = await this.myFiltersGet(name);
      if (fresh.error) return fresh;
      const state = fresh.saveState;
      if (!state) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}};
      let shareLink = "";
      try {
        if (typeof ProfileSaveStateElementUI !== "undefined" &&
            typeof ProfileSaveStateElementUI.generateSharingLink === "function") {
          shareLink = String(ProfileSaveStateElementUI.generateSharingLink(state) || "");
        }
      } catch (error) {
        shareLink = "";
      }
      const meta = state.meta_json_string || {};
      return {
        saveStateName: String(state.save_state_name),
        displayName: String(state.display_name || state.save_state_name || ""),
        isPublic: !!state.is_public,
        gameType: meta.gameType ? String(meta.gameType) : "",
        shareLink,
        iterationCount: Number(state.iteration_count) || 0
      };
    },

    async myFiltersSetPublic(name, isPublic, expectedIterationCount, confirm) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      if (confirm !== (isPublic ? "PUBLISH" : "UNPUBLISH")) {
        return {error: {code: "CONFIRM_REQUIRED", details: {expected: isPublic ? "PUBLISH" : "UNPUBLISH"}}};
      }
      const fresh = await this.myFiltersGet(name);
      if (fresh.error) return fresh;
      const existing = fresh.saveState;
      if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}};
      if (expectedIterationCount != null && existing.iteration_count !== expectedIterationCount) {
        return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}};
      }
      const target = JSON.parse(JSON.stringify(existing));
      target.is_public = isPublic ? 1 : 0;
      target.date_modified = Date.now();
      let uiError = null;
      let resultState = null;
      try {
        resultState = await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
      } catch (error) {
        uiError = String(error && error.message ? error.message : error);
      }
      let actualIteration = resultState && resultState.iteration_count != null
        ? Number(resultState.iteration_count)
        : Number(target.iteration_count) || 0;
      if (uiError != null) {
        let saved = null;
        for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
          const listed = await this.myFiltersList();
          saved = !listed.error && Array.isArray(listed.filters)
            ? listed.filters.find((filter) => filter.saveStateName === name) || null
            : null;
          if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!saved) return {error: {code: "MY_FILTERS_PUBLISH_FAILED", message: uiError}};
        actualIteration = saved.iterationCount;
      }
      return {
        saveStateName: String(target.save_state_name),
        displayName: String(target.display_name),
        isPublic: isPublic,
        iterationCount: actualIteration
      };
    },

    async myFiltersSetMetadata(name, meta, expectedIterationCount, confirm) {
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      if (confirm !== "SAVE") {
        return {error: {code: "CONFIRM_REQUIRED", details: {expected: "SAVE"}}};
      }
      const fresh = await this.myFiltersGet(name);
      if (fresh.error) return fresh;
      const existing = fresh.saveState;
      if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}};
      if (expectedIterationCount != null && existing.iteration_count !== expectedIterationCount) {
        return {error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}};
      }
      const target = JSON.parse(JSON.stringify(existing));
      if (meta && own(meta, "description")) {
        target.meta_json_string = target.meta_json_string || {};
        target.meta_json_string.saveStateDescription = String(meta.description == null ? "" : meta.description);
      }
      if (meta && own(meta, "tags") && Array.isArray(meta.tags)) {
        const tags = meta.tags.map((tag) => Number(tag));
        if (tags.some((tag) => !Number.isInteger(tag) || tag < 0)) {
          return {error: {code: "MY_FILTERS_TAG_INVALID", details: {tags: meta.tags}}};
        }
        target.tags = tags;
      }
      if (meta && own(meta, "icon")) {
        target.meta_json_string = target.meta_json_string || {};
        target.meta_json_string.customUserIcon = meta.icon == null ? null : String(meta.icon);
      }
      if (meta && own(meta, "autoUpdate")) {
        target.meta_json_string = target.meta_json_string || {};
        target.meta_json_string.autoUpdate = meta.autoUpdate == null ? null : String(meta.autoUpdate);
      }
      target.date_modified = Date.now();
      let uiError = null;
      try {
        await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
      } catch (error) {
        uiError = String(error && error.message ? error.message : error);
      }
      let saved = null;
      for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
        const verified = await this.myFiltersGet(name);
        saved = verified && !verified.error ? verified.saveState : null;
        if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const savedMeta = saved ? (saved.meta_json_string || {}) : {};
      const expectedDescription = meta && own(meta, "description")
        ? String(meta.description == null ? "" : meta.description)
        : null;
      const expectedTags = meta && own(meta, "tags") && Array.isArray(meta.tags)
        ? meta.tags.map((tag) => Number(tag))
        : null;
      const expectedIcon = meta && own(meta, "icon") && meta.icon != null ? String(meta.icon) : null;
      const expectedAutoUpdate = meta && own(meta, "autoUpdate") && meta.autoUpdate != null ? String(meta.autoUpdate) : null;
      const matches = !!saved &&
        (expectedDescription == null || String(savedMeta.saveStateDescription == null ? "" : savedMeta.saveStateDescription) === expectedDescription) &&
        (expectedTags == null || JSON.stringify((saved.tags || []).map((tag) => Number(tag))) === JSON.stringify(expectedTags)) &&
        (expectedIcon == null || String(savedMeta.customUserIcon == null ? "" : savedMeta.customUserIcon) === expectedIcon) &&
        (expectedAutoUpdate == null || String(savedMeta.autoUpdate == null ? "" : savedMeta.autoUpdate) === expectedAutoUpdate);
      if (!matches) {
        return {
          error: {
            code: "MY_FILTERS_METADATA_FAILED",
            message: uiError || "metadata update not visible",
            details: {name, saved: !!saved, uiError}
          }
        };
      }
      return {
        saveStateName: String(saved.save_state_name || name),
        displayName: String(saved.display_name || name),
        description: savedMeta.saveStateDescription == null ? null : String(savedMeta.saveStateDescription),
        tags: Array.isArray(saved.tags) ? saved.tags.map((tag) => Number(tag)) : [],
        icon: savedMeta.customUserIcon == null ? null : String(savedMeta.customUserIcon),
        autoUpdate: savedMeta.autoUpdate == null ? null : String(savedMeta.autoUpdate),
        iterationCount: Number(saved.iteration_count) || 0
      };
    },

    async myFiltersDuplicate(input, opId) {
      return withOperation(opId, async () => {
        const f = app();
        if (!f || !f.isLoaded) return {error: {code: "FILTERBLADE_NOT_LOADED"}};
        if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
          return {error: {code: "NOT_LOGGED_IN"}};
        }
        const current = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
        if (input.expectedRevision) {
          const currentRevision = await sha256(canonicalJson(current));
          if (currentRevision !== input.expectedRevision) {
            return {error: {code: "STATE_CHANGED", details: {currentRevision}}};
          }
        }
        let source = current;
        if (input.sourceSaveStateName) {
          const found = await this.myFiltersGet(input.sourceSaveStateName);
          if (found.error) return found;
          if (!found.saveState) {
            return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name: input.sourceSaveStateName}}};
          }
          source = found.saveState;
        }
        if (!source || typeof source.saveStateContent !== "string" || source.saveStateContent.length === 0) {
          return {error: {code: "STATE_INVALID", message: "source filter has no save content"}};
        }
        const now = Date.now();
        const tags = input.tags || (Array.isArray(source.tags) ? source.tags : []);
        const target = Object.assign({}, source, {
          isNull: true,
          save_state_name: typeof randomString === "function" ? randomString(14, "aA#") : randomName(14),
          display_name: String(input.name),
          uuid: PoeOAuthUtils.uuid,
          user_name: PoeOAuthUtils.userName,
          tags: tags,
          is_preset: false,
          is_public: input.isPublic ? 1 : 0,
          date_created: now,
          date_modified: now,
          iteration_count: 0,
          meta_json_string: Object.assign({}, source.meta_json_string, {saveStateDescription: input.description || ""})
        });
        let uiError = null;
        let resultState = null;
        try {
          resultState = await ProfileSaveStateEditingUI.updateSaveState(target, false, true);
        } catch (error) {
          uiError = String(error && error.message ? error.message : error);
        }
        let actualName = resultState && resultState.save_state_name
          ? String(resultState.save_state_name)
          : String(target.save_state_name);
        if (uiError != null) {
          let saved = null;
          for (let attempt = 0; attempt < 10 && saved == null; attempt++) {
            const listed = await this.myFiltersList();
            saved = !listed.error && Array.isArray(listed.filters)
              ? listed.filters
                  .filter((filter) => filter.displayName === String(target.display_name))
                  .sort((left, right) => right.dateModified - left.dateModified)[0] || null
              : null;
            if (saved == null) await new Promise((resolve) => setTimeout(resolve, 200));
          }
          if (!saved) {
            return {error: {code: "MY_FILTERS_DUPLICATE_FAILED", message: uiError}};
          }
          actualName = saved.saveStateName;
        }
        return {
          saveStateName: actualName,
          displayName: String(target.display_name),
          iterationCount: 0,
          revision: await sha256(canonicalJson(source))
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
      if (f && f.changeStorage && typeof f.changeStorage.addAndApplyChange !== "function") {
        missing.push("gFilterBlade.changeStorage.addAndApplyChange");
      }
      if (f && f.changeStorage && typeof f.changeStorage.countChanges !== "function") {
        missing.push("gFilterBlade.changeStorage.countChanges");
      }
      if (f && f.changeStorage && typeof f.changeStorage.setCurrentlyActiveSaveState !== "function") {
        missing.push("gFilterBlade.changeStorage.setCurrentlyActiveSaveState");
      }
      if (f && (!f.commandManager || !f.commandManager.entryBuilderDictionary)) {
        missing.push("gFilterBlade.commandManager.entryBuilderDictionary");
      }
      if (f && (!f.filterData || !f.filterData.waypoints || typeof f.filterData.waypoints.getByID !== "function")) {
        missing.push("gFilterBlade.filterData.waypoints");
      }
      if (f && (!f.itemsData || !f.itemsData.itemsBasetypeDictionary)) {
        missing.push("gFilterBlade.itemsData.itemsBasetypeDictionary");
      }
      if (f && !f.optionData) {
        missing.push("gFilterBlade.optionData");
      }
      if (typeof ConditionalChange === "undefined") missing.push("ConditionalChange");
      if (typeof ConditionalChange !== "undefined" && typeof ConditionalChange.createChangeValue !== "function") {
        missing.push("ConditionalChange.createChangeValue");
      }
      if (typeof getFilterIdentStrategy !== "function") missing.push("getFilterIdentStrategy");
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
        for (const table of [
          "soundTypes", "soundID", "communitySounds", "beamColors",
          "mapIconSizes", "mapIconColors", "mapIconShapes"
        ]) {
          if (!Array.isArray(VisualEditor[table]) || VisualEditor[table].length === 0) {
            missing.push("VisualEditor." + table);
          }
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

  window.${BRIDGE_GLOBAL} = bridge;
})();
`;
