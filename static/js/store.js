/*
 * MarkPad — local storage with a blocked-storage fallback.
 *
 * Everything lives on this device. Private browsing can throw on *access* to
 * localStorage, so the probe is inside try/catch and an in-memory map keeps the
 * session usable when storage is unavailable.
 */
(function () {
  "use strict";

  var KEY_DOC = "markpad.doc";
  var KEY_TABS = "markpad.tabs";
  var KEY_SETTINGS = "markpad.settings";
  var KEY_THEME = "markpad.theme";
  var KEYS = [KEY_DOC, KEY_TABS, KEY_SETTINGS, KEY_THEME];
  var MAX_DOCS = 50;

  var memory = Object.create(null);
  var protectedKeys = Object.create(null);
  var recoveryNeeded = false;

  function recoveryKey(key) { return "markpad.recovery." + key.slice("markpad.".length); }

  function backing() {
    try {
      var ls = window.localStorage;
      if (!ls) return null;
      ls.getItem(KEY_TABS);
      return ls;
    } catch (err) {
      return null;
    }
  }

  var store = backing();

  function readRaw(key) {
    if (key in memory) return memory[key];
    try {
      if (store) return store.getItem(key);
    } catch (err) {
      protectedKeys[key] = true;
      recoveryNeeded = true;
    }
    return null;
  }

  function writeRaw(key, value) {
    if (protectedKeys[key]) {
      memory[key] = value;
      return false;
    }
    try {
      if (store) {
        store.setItem(key, value);
        delete memory[key];
        return true;
      }
    } catch (err) { /* quota or blocked storage: fall back to memory */ }
    memory[key] = value;
    return false;
  }

  function removeRaw(key) {
    try {
      if (store) {
        store.removeItem(key);
        if (store.getItem(key) !== null) return false;
      }
      delete memory[key];
      delete protectedKeys[key];
      return true;
    } catch (err) {
      return false;
    }
  }

  function preserveCorrupt(key, raw) {
    recoveryNeeded = true;
    var target = recoveryKey(key);
    try {
      if (!store) throw new Error("Storage unavailable");
      var existing = store.getItem(target);
      if (existing === null || existing === raw) {
        store.setItem(target, raw);
        return;
      }
      var n = 2;
      while (store.getItem(target + "." + n) !== null) {
        if (store.getItem(target + "." + n) === raw) return;
        n++;
      }
      store.setItem(target + "." + n, raw);
    } catch (err) {
      protectedKeys[key] = true;
    }
  }

  function readJSON(key, fallback) {
    var raw = readRaw(key);
    if (raw === null || raw === "") return fallback;
    try {
      var value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch (err) { /* preserve below */ }
    preserveCorrupt(key, raw);
    return fallback;
  }

  function cleanDoc(d) {
    if (!d || typeof d !== "object") return null;
    return {
      id: typeof d.id === "string" && d.id ? d.id.slice(0, 80) : "",
      key: typeof d.key === "string" ? d.key : "",
      title: typeof d.title === "string" ? d.title.slice(0, 160) : "Untitled",
      text: typeof d.text === "string" ? d.text : "",
      mode: d.mode === "code" || d.mode === "plain" || d.mode === "markdown" ? d.mode : "markdown",
      language: typeof d.language === "string" ? d.language : "javascript"
    };
  }

  function getDoc() {
    var d = cleanDoc(readJSON(KEY_DOC, {}));
    return { title: d.title, text: d.text, mode: d.mode, language: d.language };
  }

  function getTabs() {
    var existed = readRaw(KEY_TABS) !== null || !!protectedKeys[KEY_TABS];
    var raw = readJSON(KEY_TABS, null);
    if (raw && Array.isArray(raw.items)) {
      var items = [];
      var seen = Object.create(null);
      for (var i = 0; i < raw.items.length; i++) {
        var d = cleanDoc(raw.items[i]);
        if (!d) {
          preserveCorrupt(KEY_TABS, readRaw(KEY_TABS));
          continue;
        }
        if (!d.id || seen[d.id]) {
          do {
            d.id = "d" + items.length + "_" + Math.random().toString(36).slice(2, 8);
          } while (seen[d.id]);
        }
        seen[d.id] = true;
        items.push(d);
      }
      if (items.length) {
        var activeId = typeof raw.activeId === "string" && seen[raw.activeId]
          ? raw.activeId : items[0].id;
        return { items: items, activeId: activeId };
      }
    } else if (raw) {
      preserveCorrupt(KEY_TABS, readRaw(KEY_TABS));
    }
    // Migrate the previous single-document format.
    var legacy = existed
      ? { title: "Untitled", text: "", mode: "markdown", language: "javascript" }
      : getDoc();
    var first = {
      id: "d0",
      key: "",
      title: legacy.title,
      text: legacy.text,
      mode: legacy.mode,
      language: legacy.language
    };
    return { items: [first], activeId: first.id };
  }

  function setTabs(state) {
    if (!state || !Array.isArray(state.items)) return false;
    try {
      var items = [];
      for (var i = 0; i < state.items.length; i++) {
        var d = cleanDoc(state.items[i]);
        if (!d || !d.id) return false;
        items.push(d);
      }
      if (!items.length) return false;
      var ok = writeRaw(KEY_TABS, JSON.stringify({
        items: items,
        activeId: typeof state.activeId === "string" ? state.activeId : items[0].id
      }));
      if (ok) {
        var legacy = readRaw(KEY_DOC);
        if (legacy !== null) {
          if (legacy !== "") readJSON(KEY_DOC, null);
          if (!protectedKeys[KEY_DOC]) removeRaw(KEY_DOC);
        }
      }
      return ok;
    } catch (err) {
      return false;
    }
  }

  function getTheme() {
    var v = readRaw(KEY_THEME);
    if (v === "light" || v === "dark") return v;
    var s = readJSON(KEY_SETTINGS, {});
    return s.theme === "light" ? "light" : "dark";
  }

  function getSettings() {
    var s = readJSON(KEY_SETTINGS, {});
    var size = Number(s.fontSize);
    if (!isFinite(size) || size !== Math.round(size)) size = 14;
    var theme = readRaw(KEY_THEME);
    return {
      theme: theme === "light" || theme === "dark" ? theme : (s.theme === "light" ? "light" : "dark"),
      pane: s.pane === "preview" || s.pane === "ideas" || s.pane === "none" ? s.pane : "preview",
      fontSize: Math.min(20, Math.max(12, size)),
      wrap: s.wrap !== false
    };
  }

  function setSettings(patch) {
    var s = readJSON(KEY_SETTINGS, {});
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k) && patch[k] != null && k !== "__proto__") s[k] = patch[k];
    }
    try {
      return writeRaw(KEY_SETTINGS, JSON.stringify(s));
    } catch (err) {
      return false;
    }
  }

  function setTheme(theme) {
    var v = theme === "light" ? "light" : "dark";
    var a = setSettings({ theme: v });
    var b = writeRaw(KEY_THEME, v);
    return a && b;
  }

  function clearAll() {
    var ok = true;
    var keys = Object.create(null);
    KEYS.forEach(function (key) {
      keys[key] = true;
      keys[recoveryKey(key)] = true;
    });
    try {
      if (store) {
        for (var i = 0; i < store.length; i++) {
          var k = store.key(i);
          if (k && (k.indexOf("markpad.recovery.") === 0 || k === "__markpad_probe__")) keys[k] = true;
        }
      }
    } catch (err) {
      ok = false;
    }
    Object.keys(keys).forEach(function (key) {
      if (!removeRaw(key)) ok = false;
    });
    if (ok) recoveryNeeded = false;
    return ok;
  }

  function isPersistent() {
    try {
      if (!store) return false;
      var probe = "markpad.probe";
      store.setItem(probe, "1");
      store.removeItem(probe);
      return Object.keys(memory).length === 0;
    } catch (err) {
      return false;
    }
  }

  window.Store = {
    MAX_DOCS: MAX_DOCS,
    getDoc: getDoc,
    getTabs: getTabs,
    setTabs: setTabs,
    getSettings: getSettings,
    setSettings: setSettings,
    getTheme: getTheme,
    setTheme: setTheme,
    clearAll: clearAll,
    isPersistent: isPersistent,
    hasRecovery: function () { return recoveryNeeded; },
    getRecovery: function () {
      var out = [];
      try {
        if (store) {
          for (var i = 0; i < store.length; i++) {
            var k = store.key(i);
            if (k && k.indexOf("markpad.recovery.") === 0) out.push({ key: k, data: store.getItem(k) });
          }
          Object.keys(protectedKeys).forEach(function (key) {
            var data = store.getItem(key);
            if (data !== null) out.push({ key: key, data: data });
          });
        }
      } catch (err) { /* report what could be read */ }
      return out;
    }
  };
})();
