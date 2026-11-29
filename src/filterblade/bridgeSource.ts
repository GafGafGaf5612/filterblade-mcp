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

  function friendlyProperty(ident) {
    return {
      SetTextColor: "textColor",
      SetBorderColor: "borderColor",
      SetBackgroundColor: "backgroundColor",
      SetFontSize: "fontSize",
      ShowHide: "visibility"
    }[ident] || ident;
  }

  function diffChanges(before, after) {
    const beforeMap = changeMap(before);
    const afterMap = changeMap(after);
    const changes = [];
    for (const [key, value] of afterMap) {
      if (!beforeMap.has(key) || JSON.stringify(beforeMap.get(key)) !== JSON.stringify(value)) {
        const [ruleId, ident] = key.split("|");
        changes.push({ruleId, property: friendlyProperty(ident), identifier: ident, from: beforeMap.has(key) ? beforeMap.get(key) : null, to: value});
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
    if (!f.fileSelectionHandler.handleCustomFile) return;
    await f.fileSelectionHandler.handleCustomFile(JSON.stringify(raw), "saveFile");
    const started = Date.now();
    while (Date.now() - started < 15000) {
      if (!f.changeStorage.isCurrentlyLoadingSaveState) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const bridge = {
    version: 1,

    getState() {
      return app().changeStorage.getAutoSave();
    },

    saveState() {
      return app().changeStorage.getAutoSave();
    },

    async loadState(json) {
      const f = app();
      try {
        if (f.changeStorage.setCurrentlyActiveSaveState) {
          f.changeStorage.setCurrentlyActiveSaveState(null);
        }
        await f.fileSelectionHandler.handleCustomFile(json, "saveFile");
      } catch (error) {
        return {error: {code: "STATE_INVALID", message: String(error && error.message ? error.message : error)}};
      }
      const started = Date.now();
      while (Date.now() - started < 20000) {
        if (!f.changeStorage.isCurrentlyLoadingSaveState) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const save = f.changeStorage.getAutoSave();
      return {
        revision: await sha256(canonicalJson(save)),
        changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
        saveState: save
      };
    },

    async applyEdits(edits, options) {
      const f = app();
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const before = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
      const beforeRevision = await sha256(canonicalJson(before));
      if (options.expectedRevision !== beforeRevision) {
        return {error: {code: "STATE_CHANGED", details: {currentRevision: beforeRevision}}};
      }

      const allowed = new Set();
      for (const edit of edits) {
        const {item, entry} = entryFor(edit.id);
        if (!item || !entry) return {error: {code: "RULE_NOT_FOUND", details: {id: edit.id}}};
        if (!entry.isActive_ForUser() && !options.allowInactive) {
          return {error: {code: "RULE_INACTIVE", details: {id: edit.id, reason: entry.getStrictnessInfo()}}};
        }
        const tag = item.utilStats && item.utilStats.itemTag ? item.utilStats.itemTag.value : "";
        const ve = new VisualEditor(entry, [item], "");
        ve.getValuesFromFilterEntry();
        if (edit.style && edit.style.textColor) {
          await ve.set_Value(0, edit.style.textColor);
          allowed.add(edit.id + "|textColor");
          allowed.add(tag + "|textColor");
        }
        if (edit.style && edit.style.borderColor) {
          await ve.set_Value(1, edit.style.borderColor);
          allowed.add(edit.id + "|borderColor");
          allowed.add(tag + "|borderColor");
        }
        if (edit.style && edit.style.backgroundColor) {
          await ve.set_Value(2, edit.style.backgroundColor);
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

      const after = f.changeStorage.getAutoSave();
      const afterRevision = await sha256(canonicalJson(after));
      const changes = diffChanges(before, after);
      const unexpected = changes.filter((change) => !allowed.has(change.ruleId + "|" + change.property));
      if (unexpected.length > 0) {
        await restoreState(before);
        return {error: {code: "POSTCONDITION_FAILED", details: {changes, unexpected}}};
      }
      if (options.dryRun) {
        await restoreState(before);
        return {data: {beforeRevision, revision: beforeRevision, changes, dryRun: true, saveState: before}};
      }
      return {data: {beforeRevision, revision: afterRevision, changes, dryRun: false, saveState: after}};
    },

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

    async exportVariants() {
      const f = app();
      const fh = f.fileSelectionHandler;
      const initial = fh.getCurrentFilterObject().strictness;
      const levels = fh.getCurrentFilterObject().filterBranch.strictnessLevels;
      const files = [];
      for (let i = 0; i < levels.length; i++) {
        await fh.selectFilter("strictness", levels[i]);
        files.push({index: i, strictness: levels[i].name, text: f.filterData.compileFullText()});
      }
      await fh.selectFilter("strictness", initial);
      return {
        files,
        saveState: f.changeStorage.getAutoSave(),
        versions: {
          app: f.aversion,
          filter: filterVersion(),
          optionFile: f.loggedGlobals ? f.loggedGlobals.OptionFileVersion : null
        }
      };
    },

    myFiltersList() {
      const f = app();
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return Promise.resolve({error: {code: "NOT_LOGGED_IN"}});
      }
      return new Promise((resolve) => {
        BackendFacade.getAllProfileSaveStates(
          (list) => resolve({
            filters: (list || []).map((state) => ({
              saveStateName: state.save_state_name,
              displayName: state.display_name,
              iterationCount: state.iteration_count,
              dateModified: state.date_modified,
              isPublic: !!state.is_public,
              gameType: state.meta_json_string && state.meta_json_string.gameType ? state.meta_json_string.gameType : (state.meta_json_string && state.meta_json_string.lastGameType) || "",
              baseFilter: state.meta_json_string && state.meta_json_string.baseFilter ? state.meta_json_string.baseFilter : "",
              tags: state.tags || []
            }))
          }),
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

    async myFiltersLoad(name) {
      const found = await this.myFiltersGet(name);
      if (found.error) return found;
      const f = app();
      try {
        if (f.changeStorage.setCurrentlyActiveSaveState) f.changeStorage.setCurrentlyActiveSaveState(null);
        await f.fileSelectionHandler.handleCustomFile(JSON.stringify(found.saveState), "saveFile");
      } catch (error) {
        return {error: {code: "STATE_INVALID", message: String(error && error.message ? error.message : error)}};
      }
      const started = Date.now();
      while (Date.now() - started < 20000) {
        if (!f.changeStorage.isCurrentlyLoadingSaveState) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const save = f.changeStorage.getAutoSave();
      return {
        revision: await sha256(canonicalJson(save)),
        changeCount: f.changeStorage.countChanges ? f.changeStorage.countChanges() : 0,
        saveState: save
      };
    },

    async myFiltersSave(input) {
      const f = app();
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return {error: {code: "NOT_LOGGED_IN"}};
      }
      const current = JSON.parse(JSON.stringify(f.changeStorage.getAutoSave()));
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
        const list = f.changeUI && f.changeUI.profileSaveStateUI ? f.changeUI.profileSaveStateUI.saveStateDataList : [];
        const existing = (list || []).find((candidate) => candidate.save_state_name === input.saveStateName);
        if (!existing) return {error: {code: "MY_FILTERS_NOT_FOUND", details: {name: input.saveStateName}}};
        if (input.expectedIterationCount != null && existing.iteration_count !== input.expectedIterationCount) {
          return {error: {code: "CLOUD_CONFLICT", details: {expected: input.expectedIterationCount, actual: existing.iteration_count}}};
        }
        target = JSON.parse(JSON.stringify(existing));
        target.isNull = false;
        target.display_name = input.name || target.display_name;
        target.saveStateContent = current.saveStateContent;
        target.is_public = input.isPublic ? 1 : 0;
        target.tags = tags;
        target.date_modified = now;
        target.meta_json_string = Object.assign({}, target.meta_json_string, {saveStateDescription: description});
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
    },

    myFiltersDelete(name, expectedIterationCount, confirm) {
      const f = app();
      if (typeof PoeOAuthUtils === "undefined" || !PoeOAuthUtils.isLoggedIn()) {
        return Promise.resolve({error: {code: "NOT_LOGGED_IN"}});
      }
      if (confirm !== "DELETE") return Promise.resolve({error: {code: "CONFIRM_REQUIRED"}});
      const list = f.changeUI && f.changeUI.profileSaveStateUI ? f.changeUI.profileSaveStateUI.saveStateDataList : [];
      const existing = (list || []).find((candidate) => candidate.save_state_name === name);
      if (!existing) return Promise.resolve({error: {code: "MY_FILTERS_NOT_FOUND", details: {name}}});
      if (expectedIterationCount != null && existing.iteration_count !== expectedIterationCount) {
        return Promise.resolve({error: {code: "CLOUD_CONFLICT", details: {expected: expectedIterationCount, actual: existing.iteration_count}}});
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
