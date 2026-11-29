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

  const bridge = {
    version: 1,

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
